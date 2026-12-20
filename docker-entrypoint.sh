#!/bin/sh
set -e

CONFIG_FILE="/homebridge/config.json"
PKG_FILE="/homebridge/package.json"
mkdir -p /homebridge /homebridge/node_modules

# Ensure homebridge-ha-zero is registered in /homebridge/package.json & node_modules
# because homebridge/homebridge runs with -P /var/lib/homebridge/node_modules --strict-plugin-resolution
node -e '
  const fs = require("fs");
  const pkgPath = "/homebridge/package.json";
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch (e) {}
  pkg.dependencies = pkg.dependencies || {};
  if (!pkg.dependencies.homebridge) {
    pkg.dependencies.homebridge = "2.5.1";
  }
  pkg.dependencies["homebridge-ha-zero"] = "file:/opt/homebridge-ha-zero";
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
'
ln -sfn /opt/homebridge-ha-zero /homebridge/node_modules/homebridge-ha-zero

if [ ! -f "$CONFIG_FILE" ]; then
  node -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const bytes = crypto.randomBytes(5);
    const mac = ["0E", ...Array.from(bytes, b => b.toString(16).padStart(2, "0").toUpperCase())].join(":");
    const pin = `${crypto.randomInt(100,999)}-${crypto.randomInt(10,99)}-${crypto.randomInt(100,999)}`;
    const cfg = {
      bridge: {
        name: "Homebridge Umbrel",
        username: mac,
        port: 51826,
        pin
      },
      accessories: [],
      platforms: [
        {
          name: "Config",
          port: 8580,
          platform: "config"
        },
        {
          name: "Home Assistant Auto-Bridge",
          platform: "HomeAssistantAutoBridge"
        }
      ]
    };
    fs.writeFileSync("/homebridge/config.json", JSON.stringify(cfg, null, 2));
  '
else
  node -e '
    const fs = require("fs");
    try {
      const cfg = JSON.parse(fs.readFileSync("/homebridge/config.json", "utf8"));
      cfg.platforms = Array.isArray(cfg.platforms) ? cfg.platforms : [];
      const configPlatform = cfg.platforms.find(p => p && p.platform === "config");
      if (configPlatform) {
        configPlatform.port = 8580;
      }
      if (!cfg.platforms.some(p => p && p.platform === "HomeAssistantAutoBridge")) {
        cfg.platforms.push({
          name: "Home Assistant Auto-Bridge",
          platform: "HomeAssistantAutoBridge"
        });
      }
      fs.writeFileSync("/homebridge/config.json", JSON.stringify(cfg, null, 2));
    } catch (e) {}
  '
fi

exec /init
