# The deploy applet's migration preview for Rails (2.81.0; deploy applet design §3.5). Piped to `ruby` in a new
# release, before anything live changes: it boots the app (config/environment, in the environment the migrate command
# names), lists the migrations schema_migrations doesn't hold, and runs each one's `up` in a transaction it always rolls
# back. Rails has no dry run, so the helper wraps the adapter's execute methods: a statement the adapter's own
# write_query? calls a write is recorded with its bindings and never sent, and a read is sent, so a migration's schema
# lookups see the real database. The session is read-only as well, so a write that gets past the wrappers (a
# migration's own Ruby reaching the driver) fails the preview rather than writing.
#
# Only PostgreSQL and SQLite: their sessions can be made read-only, and their DDL is undone by a rollback. MySQL's and
# MariaDB's DDL commits on its own, which no rollback undoes, and SQL Server has no read-only session: with migrations
# pending, the preview refuses those. It isn't exact where a statement depends on what an earlier one would have
# changed: a lookup of a table or column a pending migration adds fails the preview, and a read of rows one adds or
# changes sees the database as it is. On SQLite, Rails changes a column by copying its table and reading the copy back,
# which the preview never made: that fails the preview too. An app that migrates several databases is refused.
#
# It prints one `migrations` event, framed with the run's marker (ARGV[0]), and always exits 0: a failed preview is
# reported in the event, and the deploy can still go on. Ruby 2.5+ and Rails 6.1 to 8, no dependencies beyond the app's
# own.

require 'json'

# The migrate command's RAILS_ENV, which the core writes in; nil keeps the server's own.
RAILS_ENV_FROM_MIGRATE = nil

module DeployRailsPreview
  MARKER = ARGV[0].to_s
  # The longest event line the core reads whole (DEPLOY_EVENT_LINE_MAX_BYTES), as the other previews have it.
  MAX_BYTES = [1024, Integer(ARGV[1].to_s, 10, exception: false) || 4 * 1024 * 1024].max
  TOO_LARGE = "The migration preview is larger than #{MAX_BYTES / 1024} KiB, so it is not shown.".freeze

  # The adapter's methods a statement reaches the database through, from Rails 6.1 to 8: the public ones, and 7.1+'s
  # internal ones for the paths that skip them. The first wrapped one a statement reaches records it.
  ALWAYS_WRITES = %i[exec_insert exec_update exec_delete].freeze
  MAY_WRITE = %i[execute exec_query internal_exec_query internal_execute raw_execute].freeze

  # The adapters' names, as the SQL classifier's engines.
  ENGINES = {
    'postgresql' => 'pgsql',
    'postgis' => 'pgsql',
    'sqlite' => 'sqlite',
    'mysql2' => 'mysql',
    'trilogy' => 'mysql',
    'sqlserver' => 'sqlsrv',
  }.freeze

  # The engines it previews: how to make the session read-only, how to read that back, and the answer that says so.
  READ_ONLY = {
    'pgsql' => ['SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', 'SHOW transaction_read_only', 'on'],
    'sqlite' => ['PRAGMA query_only = ON', 'PRAGMA query_only', '1'],
  }.freeze

  # A preview that stops with its own message; TooLarge once the recorded SQL outgrows the event.
  class Refused < StandardError; end
  class TooLarge < StandardError; end

  @driver = nil
  @statements = nil
  @bytes = 0

  module_function

  def driver
    @driver
  end

  def recording?
    !@statements.nil?
  end

  # Text as JSON carries it: UTF-8, with what isn't replaced.
  def text(value)
    value = value.to_s
    value = value.dup.force_encoding(Encoding::UTF_8) unless value.encoding == Encoding::UTF_8
    value.valid_encoding? ? value : value.scrub("�")
  end

  def emit(event)
    line = ->(body) { "\x1e#{MARKER}\x1f#{JSON.generate({ 'type' => 'migrations' }.merge(body))}\n" }
    out = line.call(event)
    if out.bytesize > MAX_BYTES
      out = line.call('driver' => event['driver'], 'pending' => [], 'tableMissing' => event['tableMissing'],
                      'error' => TOO_LARGE)
    end
    STDOUT.write(out)
    STDOUT.flush
  end

  def failed(message)
    emit('driver' => @driver, 'pending' => [], 'tableMissing' => false, 'error' => text(message))
  end

  def describe(error)
    "#{error.class}: #{text(error.message).lines.first.to_s.strip[0, 500]}"
  end

  # A binding as JSON can carry it: the value the database would get, dates as text, anything else as its text.
  def binding_of(bind)
    value = bind.respond_to?(:value_for_database) ? bind.value_for_database : bind
    case value
    when nil, true, false, Integer then value
    when Float then value.finite? ? value : value.to_s
    when Symbol then value.to_s
    when String then text(value)
    else
      if value.respond_to?(:strftime)
        value.strftime(value.respond_to?(:hour) ? '%Y-%m-%d %H:%M:%S' : '%Y-%m-%d')
      elsif defined?(BigDecimal) && value.is_a?(BigDecimal)
        value.to_s('F')
      else
        text(value)
      end
    end
  end

  def record(sql, binds)
    statement = { 'sql' => text(sql), 'bindings' => binds.map { |bind| binding_of(bind) } }
    @bytes += statement['sql'].bytesize + statement['bindings'].sum { |value| value.to_s.bytesize + 8 } + 32
    raise TooLarge if @bytes > MAX_BYTES

    @statements << statement
  end

  # The wrappers, prepended to the adapter's class: a write is recorded and answered with nothing, a read goes on. Each
  # keeps its method's visibility.
  def recorder(klass)
    preview = self
    nothing = Class.new(ActiveRecord::Result) do
      def initialize
        super([], [])
      end

      # What a driver's own result answers, for the callers that read one.
      def clear; end

      def free; end

      def values
        []
      end

      def fields
        []
      end

      def cmd_tuples
        0
      end

      def ntuples
        0
      end

      def affected_rows
        0
      end
    end
    Module.new do
      (ALWAYS_WRITES + MAY_WRITE).each do |name|
        next unless klass.method_defined?(name) || klass.private_method_defined?(name)

        always = ALWAYS_WRITES.include?(name)
        define_method(name) do |sql, *args, **options, &block|
          if preview.recording? && (always || !respond_to?(:write_query?, true) || send(:write_query?, sql.to_s))
            preview.record(sql, args[1].is_a?(Array) ? args[1] : [])
            next %i[exec_update exec_delete].include?(name) ? 0 : nothing.new
          end
          options.empty? ? super(sql, *args, &block) : super(sql, *args, **options, &block)
        end
        private name if klass.private_method_defined?(name)
      end
    end
  end

  # SQLite's table copy (alter_table), refused while recording: it reads back a table the preview never made.
  def copy_guard
    Module.new do
      define_method(:alter_table) do |table_name, *args, **options, &block|
        if DeployRailsPreview.recording?
          raise Refused, "On SQLite, Rails changes the table #{table_name} by copying it, which the preview can’t show."
        end

        options.empty? ? super(table_name, *args, &block) : super(table_name, *args, **options, &block)
      end
      private :alter_table
    end
  end

  def engine(connection)
    found = ENGINES[connection.adapter_name.to_s.downcase]
    found == 'mysql' && connection.respond_to?(:mariadb?) && connection.mariadb? ? 'mariadb' : found
  end

  def run
    root = Dir.pwd
    return failed('The release has no config/environment.rb to boot.') unless File.file?(File.join(root, 'config', 'environment.rb'))

    ENV['RAILS_ENV'] = RAILS_ENV_FROM_MIGRATE if RAILS_ENV_FROM_MIGRATE
    require File.join(root, 'config', 'environment')
    return failed('The app doesn’t load Active Record.') unless defined?(ActiveRecord::Base) && ActiveRecord.respond_to?(:version)
    if ActiveRecord.version < Gem::Version.new('6.1')
      return failed("The Rails preview needs Rails 6.1 or newer; this app has #{ActiveRecord.version}.")
    end

    base = ActiveRecord::Base
    connection = base.respond_to?(:lease_connection) ? base.lease_connection : base.connection
    @driver = engine(connection)
    environment = defined?(Rails) && Rails.respond_to?(:env) ? Rails.env.to_s : ENV['RAILS_ENV'] || 'development'
    databases = base.configurations.configs_for(env_name: environment).length
    return failed("The Rails preview covers one database, and this app migrates #{databases}.") if databases > 1

    pool = base.connection_pool
    context = pool.respond_to?(:migration_context) ? pool.migration_context : connection.migration_context
    table_missing = !connection.table_exists?(base.schema_migrations_table_name)
    applied = table_missing ? [] : context.get_all_versions.map(&:to_i)
    waiting = context.migrations.reject { |migration| applied.include?(migration.version.to_i) }
    if waiting.empty?
      return emit('driver' => @driver, 'pending' => [], 'tableMissing' => table_missing, 'error' => nil)
    end

    if %w[mysql mariadb].include?(@driver)
      name = @driver == 'mariadb' ? 'MariaDB' : 'MySQL'
      return failed("On #{name}, a schema change commits on its own, which no rollback undoes: the Rails preview runs " \
                    'only on PostgreSQL and SQLite.')
    end
    session = READ_ONLY[@driver]
    return failed('The Rails preview runs only on PostgreSQL and SQLite, whose sessions it can make read-only.') if session.nil?

    emit('driver' => @driver, 'pending' => preview(connection, session, waiting), 'tableMissing' => table_missing,
         'error' => nil)
  end

  # Each waiting migration's `up`, recorded, in a read-only session and a transaction always rolled back.
  def preview(connection, session, waiting)
    make_read_only, check, read_only = session
    klass = connection.class
    klass.prepend(recorder(klass))
    klass.prepend(copy_guard) if @driver == 'sqlite' && klass.private_method_defined?(:alter_table)
    ActiveRecord::Migration.verbose = false
    connection.execute(make_read_only)
    pending = []
    connection.transaction do
      unless connection.select_value(check).to_s.downcase == read_only
        raise Refused, 'The database didn’t make the session read-only, so nothing was previewed.'
      end

      waiting.each { |migration| pending << migrate(migration) }
      raise ActiveRecord::Rollback
    end
    pending
  end

  def migrate(migration)
    name = File.basename(migration.filename.to_s, '.rb')
    @statements = []
    begin
      migration.migrate(:up)
    rescue Refused => error
      raise Refused, "#{name}: #{error.message}"
    rescue TooLarge
      raise
    rescue StandardError, ScriptError => error
      raise Refused, "#{name}: #{describe(error)}"
    end
    { 'name' => name, 'statements' => @statements }
  ensure
    @statements = nil
  end
end

begin
  # What the app and its migrations print stays out of the event's stream.
  $stdout = File.open(File::NULL, 'w')
  DeployRailsPreview.run
rescue DeployRailsPreview::TooLarge
  DeployRailsPreview.failed(DeployRailsPreview::TOO_LARGE)
rescue DeployRailsPreview::Refused => error
  DeployRailsPreview.failed(error.message)
rescue StandardError, ScriptError => error
  DeployRailsPreview.failed(DeployRailsPreview.describe(error))
end
exit 0
