# Umbrel HomeKit Auto-Bridge

Zero-config **Home Assistant → Apple HomeKit** bridge for UmbrelOS, powered by **Homebridge** & **HAP-NodeJS**.

## Key Features
- **Auto-discovers Home Assistant on Umbrel** (`127.0.0.1:8123`, `umbrel.local:8123`, etc.)
- **Auto-maps** lights, switches, input booleans, fans, thermostats, locks, covers/garage doors, sensors, binary sensors, and cameras (with FFmpeg H.264 SRTP) to HomeKit HAP — zero manual `config.json` editing
- **Clean Web Dashboard** (`:8581`) with one-scan **HomeKit Pairing QR Code**, 8-digit PIN, and **Room Sync** from Home Assistant Areas
- **Built-in `/mcp` endpoint** (`POST /mcp`) for remote Antigravity control (`get_bridge_status`, `list_devices`, `control_device`, `sync_rooms`, `toggle_entity_exposure`, `reset_pairing`)
- **Homebridge compatible**: maintains `/config/config.json` and HAP `persist/` so advanced Homebridge workflows remain available

## Installing via Central App Store
Add `https://github.com/qwer8qaz8/umbrel-app-store` in Umbrel **App Store → ... → Community App Stores**, then install **HomeKit Auto-Bridge**.
