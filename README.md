# Watch It

Web app for neighbourhood patrols, starting with Ward 42 in Pretoria, Gauteng. It runs on Cloudflare's free plan.

| Folder | What it is |
| --- | --- |
| `public/` | The app itself: plain HTML, CSS and JavaScript with no build step |
| `server/` | The server, a Cloudflare Worker. `watch.js` holds the database, live positions, radio and calls in one Durable Object; `api.js` has the rules |
| `areas/` | One file per ward: province, city, boundary, streets and sections |
| `tools/` | `AreaBuilder` makes area files, `LocalTest` runs the app on this computer |

## Putting it live

A push to `main` on GitHub goes live by itself once Cloudflare is connected. To connect it the first time:

1. In the Cloudflare dashboard open Workers & Pages, choose Create, then import this repository. The name must be `community-watch`. Leave the build command empty and the deploy command as `npx wrangler deploy`.
2. After the first deploy, open the Worker's Settings, then Variables and Secrets. Add a **Secret** called `SETUP_CODE` with a long code that nobody can guess.
3. In the same place add a **Secret** called `DATA_KEY` (see below).
4. Open the site, sign up, and press "I have a coordinator setup code". That makes you the first coordinator. The code stops working once there is a coordinator.

Everyone after that signs up, passes the GPS check at home, and waits for a coordinator to approve them. A coordinator can also approve someone who has not done the GPS check, for example because they are on holiday.

## The encryption key (`DATA_KEY`)

Names, phone numbers and addresses are encrypted (AES-256-GCM) with `DATA_KEY`, which is kept in Cloudflare's settings and not in the database. Passwords are hashed and then mixed with the same key, so a stolen database is not enough to guess them. Make a key with this command, which copies it to the clipboard:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
```

- **Keep a copy in a password manager.** Without the key nobody can recover the details or sign in.
- Existing members are converted by themselves when the key is first used, and keep their passwords.
- Do not change or remove the key afterwards. The server then refuses all requests until the original key is back. Nothing is lost.
- `/api/config` shows `"encrypted": true` once the key is in use.
- Not encrypted this way: report text and photos, patrol notes, shifts. Cloudflare encrypts its disks, which covers those. Cloudflare can restore the database to any point in the last 30 days, so copies from before the key was added last that long.

## Run it on this computer

```powershell
dotnet run --project tools\LocalTest
```

Open http://localhost:5180/__engine and keep that tab open: it runs the server code. Then open the app at http://localhost:5180. The setup code is `LOCALTEST1`, and a test bar lets you pretend to be somewhere else. To try two members, also open http://127.0.0.1:5180. The database is empty on every start.

This uses stand-ins for Cloudflare's features, so it checks the app's own rules, not Cloudflare's behaviour.

## Settings (`wrangler.jsonc`, under `vars`)

| Setting | Meaning |
| --- | --- |
| `REQUIRE_APPROVAL` | A coordinator must approve members, also after the GPS check. |
| `HOME_MAX_DISTANCE_METRES` | How close to their street a new member must be (150). |
| `CHECK_IN_MAX_DISTANCE_METRES` | How close to a street in the booked section a check-in must be (80). |
| `MAX_GPS_ACCURACY_METRES` | GPS readings less precise than this are refused (100). |
| `MAX_PER_SLOT`, `BOOKING_DAYS_AHEAD` | People per half hour in a section (4), and how far ahead can be booked (14 days). |

`TEST_MODE` lets members pretend to be anywhere. Never set it on the live site.

## How the rules are enforced (on the server)

- **Check-in:** needs a booking and a GPS position inside that section. Bookings are per half hour. Check-in opens 15 minutes before the shift, and the patrol runs on for up to 15 minutes after it, unless the member ends it (`EARLY` and `GRACE` in `server/util.js` and `public/js/core.js`).
- **Live location:** accepted only while checked in, sent only to members of that section, to the coordinators of the ward and to coordinators of other wards who have that ward open (Live patrols), kept in memory only, and dropped when the patrol ends. Patrols end by themselves when the booked time runs out.
- **Locked phones:** a website gets no GPS while the screen is off, on Android or iPhone, and there is no permission for it. Pocket mode (`public/js/pocket.js`) keeps the screen on, black and closed to touches. Tracking a locked phone needs a real Android or iPhone app.
- **Radio and calls:** only between people who are checked in. The Radio button on the patrol card opens a panel over the map with the talk button and a list of everyone on patrol to call. Sound passes through the server, locked by the phones (see End-to-end encryption), and is not recorded.
- **PIN:** someone who is not approved yet sees a 4-digit PIN. Coordinators see it too, with a Contact button that opens WhatsApp with a message asking for the PIN, name and address. The coordinator compares the answer and decides. The PIN goes once they do.
- **Approved or not:** after the location check the app asks to turn on notifications, and whoever does gets one when a coordinator approves or rejects them.
- **Shift reminders:** each member turns them on per phone (Shifts, the map or Profile). The server's timer sends one 30 minutes before a shift and one at the start to those who have not checked in, also when the app is closed (`server/push.js`). 
- **Calendar:** "Add to calendar" on a booked shift opens Google Calendar or a calendar file for Apple, Outlook and others (`server/calendar.js`), with a reminder 30 minutes before. The calendar does not follow later changes.
- **Weather:** each booked shift shows the forecast, with a warning when thunderstorms are possible. The server gets it from Open-Meteo at most twice an hour per ward and sends only the ward's position (`server/weather.js`). It is free without an account while the app has no income or adverts, and the credit link at the bottom of the profile must stay.
- **Directions:** "Take me there" on open incidents and SOS alerts of others opens Google Maps or Waze.
- **SOS and incidents:** an SOS goes to every member of the ward, and any other report to its coordinators, as a notification on each phone where notifications are on, also when the app is closed. The reporter and other wards get nothing. Those who heard about an SOS also hear that it is over. It is tried again for an hour (SOS) or 12 hours (`alerts` in `server/push.js`). At most 30 phones at a time are told, a second or two apart, because of the free plan. A tap opens the incident. Samsung Browser can accept a notification without showing it, so members who use it are sent to Chrome (`samsung` in `public/js/install.js`).
- **Reports on WhatsApp:** after sending a report, and on each open incident for its reporter and coordinators, "Share on WhatsApp" opens WhatsApp with the kind, street, time and a map link. The member picks the group and taps Send. WhatsApp does not let an app post in a normal group by itself.
- **Known issues on WhatsApp:** "Share on WhatsApp" on a known issue opens WhatsApp with the text ready. The member picks the group and sends it. Photos, ethnicity and the name of who added it are left out (`public/js/links.js`).
- **New members:** the moment someone passes the location check, every coordinator of that ward, and nobody in other wards, gets a notification on each phone where notifications are on. It is tried again until it goes through or the member is no longer waiting. A tap opens the approval list. Someone who has not done the check 10 minutes after signing up is reported once too (`AWAY` in `server/push.js`), because they may be away from home. They are encrypted for the phone and go through the browser's own push service, for free. The server makes its own key pair and keeps it sealed in the database. An iPhone needs iOS 16.4 and the app on the home screen.
- **Reports:** the server sends them, with photos and buttons for directions and the full report, to the Telegram group of the ward through that ward's own bot (`server/telegram.js`). It keeps trying for a day if Telegram does not answer. Each ward has its own token, in a Cloudflare secret with province, city and ward in its name, such as `TELEGRAM_TOKEN_GAUTENG_PTA_WARD42`; Manage members shows the exact name. Ward 42 also still works with its old name `TELEGRAM_TOKEN`. A coordinator connects the group under Profile, Manage members. An SOS counts down 5 seconds first, so a wrong tap can be cancelled. While no group is connected, reports only go to the app and its notifications. Closing an incident is shown in the app and on the report page, but only a closed SOS sends a message to the group. Report links work for 30 days.

A GPS position sent by a phone can be faked by someone determined. That is why coordinator approval is on by default.

## Security

- **Sign-in:** the cookie cannot be read by scripts, is never sent from other sites, and stops working on the server at sign-out. Members can sign out their other devices. Making a coordinator, resetting a password, changing one and deleting an account ask for the password again.
- **Passwords:** at least 8 characters with a capital letter, a small letter, a number and a special character. The list under the box ticks these off while typing. Nothing else is checked, so easily guessed ones are accepted too. After 8 wrong tries from one connection a number is locked there for 15 minutes; 40 an hour in total from anywhere.
- **Temporary passwords** from a coordinator work for 3 days and must be replaced before anything else opens.
- **End-to-end encryption:** radio and calls only (`public/js/seal.js`). Phones agree on keys with ECDH P-256 and lock the sound with AES-256-GCM; the server passes on what it cannot open. Every call and every turn to talk has new keys. Both phones in a call show a six-digit code: if the codes match, nobody sits in between. The radio has no such code, so there the phones trust the server to hand round the right keys. The server still sees who talks to whom and when. It also delivers the app itself, so whoever controls the Cloudflare or GitHub account could change the code. Locations, reports and account details are not end-to-end encrypted, because the server works with them.
- **Limits:** 30 new accounts an hour per connection, 40 reports and 80 photos a day per member.
- **Badges:** 10, 25, 50, 100, 250 and 500 patrols. The highest one shows next to a member's name, and all of them under Profile. Names and colours are in `public/js/badges.js` and `public/css/app.css`, the counting is in `server/badges.js`. A patrol counts when at least half of its streets were walked, so checking in and out again earns nothing.
- **Known issues:** at the top of Community. Coordinators add, change and remove people, vehicles and other things to look out for (`server/issues.js`, `public/js/issues.js`), with up to three photos. Only signed-in members of the same ward and coordinators see them; they are not sent to Telegram. The text is encrypted with `DATA_KEY`, the photos are not. Each item is one line with a small photo and its title, and opens into the full report. Empty fields are not shown. Removing an item deletes its photos too, and every change is in the coordinators' log.
- **Community:** the tab with shared information. Under the known issues it holds the patrol leaderboard: the 20 active members with the most patrols in all wards, by first name and the first letter of the surname, with their ward.
- **Patrol history:** Profile shows a member's own completed patrols; coordinators see the same per person under Members (`server/history.js`). It keeps dates, times, sections, notes and the names of the streets walked, not the route. It goes when the account is deleted.
- **Coordinators and wards:** every coordinator can open every ward with Switch ward (Live patrols, Manage members or Profile), see its patrols, shifts, incidents and members, and change its settings. The phone names the ward in the header `X-Ward`, which the server accepts only from coordinators and only on routes marked for it (`server/api.js`). Bookings, check-in, SOS and reports always belong to the ward where someone lives. An SOS from the coordinator's own ward still sounds while another ward is open.
- **Moving:** Move to another ward (Manage members, open a member) sets the new address and ward. It ends a running patrol, cancels coming shifts and leaves the old sections. Patrols, badges and reports stay.
- **Address:** coordinators can correct a member's street and house number under Members. The GPS distance to the old street is then removed.
- **Deleting members:** coordinators can delete a suspended member or a rejected sign-up, after typing their own password. It removes the same things as deleting your own account, except the name, which stays in the coordinator actions (encrypted with `DATA_KEY`).
- **Coordinator actions** are listed under Members, with a search bar, and kept for a year.
- **Browser rules** are in `public/_headers` and `server/index.js`. If the site moves to another address, change it in the `connect-src` line of `_headers`.
- Delete the `SETUP_CODE` secret once there is a coordinator. It only works while no ward has one, so if the last coordinator leaves, it would work again.

## Free plan limits

Limits reset at 02:00 South African time. Going over one causes errors until then, not a bill.

- 100,000 requests a day. Twenty live messages count as one, so that is about 55 hours of non-stop talking on the radio.
- 1 GB of storage. New photos are refused at 900 MB so that bookings and reports keep working.

## Adding another ward

Ward borders are redrawn before every municipal election. Take them from the Municipal Demarcation Board, not from OpenStreetMap, whose wards are from before 2016. Find the coordinates of a street in the ward (longitude first), save the official ward around it, and check in the file that `WardNo` and `MUNICNAME` are what you expect:

```powershell
curl.exe -G "https://services7.arcgis.com/oeoyTUJC8HEeYsRB/arcgis/rest/services/MDB_Wards_2026/FeatureServer/0/query" -d "geometry=28.1183,-26.2889&geometryType=esriGeometryPoint&inSR=4326&outSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&f=geojson" -o ward94.geojson
```

Then build the ward:

```powershell
dotnet run -c Release --project tools\AreaBuilder -- ward94.geojson e94 "Ward 94" "City of Ekurhuleni" Gauteng areas\e94.json
```

The words after the numbers are the ward, its city and its province. Spell the city and province the same way every time, because wards are grouped by them. A ward in a suburb with its own name, such as Alberton in the City of Ekurhuleni, can have `"suburb"` in its file, which is then shown before the city. `"secret"` in the file fixes the last part of the name of its Telegram secret. Use a new id, name and file for each ward, and add the file to the list in `server/areas.js`. The tool downloads the streets and splits them into sections of 4 to 8. Then halve them, so older people and children can manage the walk (about 2 km each):

```powershell
dotnet run -c Release --project tools\AreaBuilder -- --halve areas\e94.json
```

Halving keeps the old section ids, so it is also safe for an area in use, but run it only once. Section names come from the nearest suburb on the map, which is often wrong near the edge of the ward. Correct `suburb` in the file before halving, because halving names the sections again. Do not rebuild an area that is already in use: its section ids would change and existing bookings would point to the wrong streets.

When the borders change and a ward in use has grown, download its new official border and add only the missing streets. They become new sections at the end; existing sections, streets and bookings stay as they are. Check the suburb names of the new sections afterwards:

```powershell
dotnet run -c Release --project tools\AreaBuilder -- --extend ward42.geojson areas\w42.json
```

Then set the ward up in the app, as any coordinator:

1. Make a bot for the ward with BotFather in Telegram. In Cloudflare save its token as a secret. The name is `TELEGRAM_TOKEN_` with province, city and ward, for example `TELEGRAM_TOKEN_GAUTENG_PRETORIA_WARD43`. For a shorter one, add `"secret":"GAUTENG_PTA_WARD43"` to the ward file, after the province. Never change it for a ward in use without renaming the secret too.
2. In the app open Manage members, Switch ward, choose the ward, and connect its Telegram group.
3. Nobody is notified about new members while the ward has no coordinator of its own. Open the ward with Switch ward to approve the first ones, and make one of them coordinator.

Every ward has its own sections, members, radio, reports and Telegram group. When they join, people choose their street from a list (`public/js/streets.js`), which also finds misspelled names and fills in the city and province. Someone whose street is not on the map can say so, and coordinators then see a warning. People do not choose a ward: the app finds it from their street and the location check at home. Members only see the ward they live in.

## Before real members join

Connect the Telegram group, decide who belongs in it, and have the privacy notice checked against POPIA. Cloudflare has no data centre in Africa for this kind of storage, so members' details are stored outside South Africa.

## Credits

Map data © OpenStreetMap contributors (ODbL). Ward borders: Municipal Demarcation Board, wards 2026. Leaflet (BSD-2), Overpass typeface (OFL).
