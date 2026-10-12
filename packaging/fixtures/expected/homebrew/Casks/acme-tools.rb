cask "acme-tools" do
  arch arm: "arm64", intel: "x64"

  version "1.2.0"
  sha256 arm:   "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
         intel: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

  url "https://github.com/acme/tools/releases/download/v#{version}/acme-tools-#{version}-mac-#{arch}.dmg"
  name "Acme Tools"
  desc "Free and open-source desktop developer tools"
  homepage "https://github.com/acme/tools"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: :monterey

  app "Acme Tools.app"

  zap trash: [
    "~/Library/Application Support/acme-tools",
    "~/Library/Caches/dev.acme.tools",
    "~/Library/Caches/dev.acme.tools.ShipIt",
    "~/Library/HTTPStorages/dev.acme.tools",
    "~/Library/Preferences/dev.acme.tools.plist",
    "~/Library/Saved Application State/dev.acme.tools.savedState",
  ]
end
