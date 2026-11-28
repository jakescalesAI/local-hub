# Smart home

The **Smart home** tab lists everything LocalHub can see and switch, with what it's doing now and buttons to control it. The Assistant can use it too, through `smart_list` and `smart_act`, and any of these things can be pinned in the House tab.

**What asks first:** opening, unlocking, starting to charge, turning something on, waking a computer, pressing a button and running a scene all show a card first. A garage door or a lock always asks, whether it's opening or closing. Only the card's Allow counts. Typing "yes" in chat doesn't.

## What you connect (you enter every account and token yourself)

1. **Home Assistant** (this one matters most). In Home Assistant, open your profile, then Security, then *Long-lived access tokens*, and create one. In LocalHub, go to Settings › Services › Home Assistant and paste your address (`http://homeassistant.local:8123`) and the token. If you'd like the token to have fewer powers, create it under a Home Assistant user that isn't an admin.
2. **Everything else gets added inside Home Assistant**, using its own integrations. Each one shows up in LocalHub without further setup:
   - **Car**: *Tesla Fleet* (Tesla's official Fleet API; you create a developer app and pair a virtual key with the car) or *Teslemetry* (a paid service built on that same official API). Other car makers have their own integrations.
   - **Charger**: *Wallbox*, *Tesla Wall Connector* (works locally), *Emporia*, and others. Charging switches show up under "Car and charging" with Start and Stop.
   - **Garage door**: Chamberlain/LiftMaster **myQ** shut off third-party access in 2023, so there's no official route to it. The dependable fix is a **ratgdo** board on the opener (local, through ESPHome, about $40). Genie openers work through *Aladdin Connect*, and Meross and Tailwind openers also have integrations.
   - **Alexa**: the official route goes the other way. Home Assistant's *Amazon Alexa* integration (simplest with Home Assistant Cloud) lets you say "Alexa, turn on the kitchen" for anything in Home Assistant. Controlling the Echo speakers themselves (volume, play, announcements) has no published Amazon API. Home Assistant's *Alexa Devices* integration signs in with your Amazon account through the app's private API, so turning it on is up to you. Once it's on, Echo devices show up here under "Speakers and TVs".
   - **Kasa and Shelly plugs** that need an account or a password: use Home Assistant's *TP-Link* and *Shelly* integrations.
3. **Directly on the home network**, with no account (Smart home tab › *Add a plug or computer*):
   - **Kasa** plugs on older firmware. *Find Kasa plugs* lists the ones that answer.
   - **Shelly** relays with no password (Gen 1 and Gen 2+).
   - **Computers**, using Wake-on-LAN. Enter the computer's MAC address, and optionally its IP address so the tab can show whether it's awake. Turn on Wake-on-LAN in the computer's BIOS or network adapter settings.

## How it fits together

- `smarthome.mjs` is the back end: `/api/smart`, `/api/smart/act`, `/api/smart/devices` and `/api/smart/discover`. Home Assistant goes through Connections, so the token stays there, and the Connections permission (off, ask or allow) still applies. When both ask, you see a single card.
- Its cards share the Connections card path (`/api/connections/confirm/<id>`). That way the chat, the House tab and this tab all answer them the same way. `smarthome` loads ahead of `connections` and only answers its own ids.
- House pins have a new kind, `smart`, whose target is an id from the list (for example `ha:cover.garage_door` or `kasa:kasa-1a2b3c`). A tap on the pin still won't toggle a garage door or a lock. Those need an explicit open/close or lock/unlock.

## Next

- A pin picker in the House tab for `smart` things. Right now the Assistant links them with `house_model`.
- Live updates from Home Assistant's websocket, replacing the polling every few seconds.
- Charge limit and amps for cars and chargers (Home Assistant `number` entities), plus climate presets.
- Matter devices: through Home Assistant's Matter integration they already appear here, so no separate work is needed.
- Optional: a direct *Tesla Fleet* connection in Connections (OAuth with your own developer app), for people without Home Assistant.
