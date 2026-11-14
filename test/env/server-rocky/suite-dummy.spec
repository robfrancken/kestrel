# suite-dummy (test/env/server-rocky): a tiny test-only package, one file under /usr/share/doc/suite-dummy. The image
# builds 1.0 and 1.1 from this spec (rpmbuild --define 'suite_version <version>'), installs 1.0 and puts 1.1 in its
# local repository, whose updateinfo.xml marks it as a security update. Never install it on a real server.
Name:           suite-dummy
Version:        %{suite_version}
Release:        1
Summary:        Test-only package for the monitor applet's pending updates
License:        MIT
BuildArch:      noarch

%description
A test-only package: the test environment installs 1.0 and offers 1.1 from
its local repository as a security update.

%install
mkdir -p %{buildroot}%{_datadir}/doc/suite-dummy
printf 'suite-dummy %s: a test-only package (test/env/server-rocky).\n' '%{version}' \
  > %{buildroot}%{_datadir}/doc/suite-dummy/README

%files
%{_datadir}/doc/suite-dummy/README
