# Discord timer bot

A Discord timer bot with a setup button and a `/timer` command. Users can create multiple timers, see a live countdown, cancel a timer, and receive three direct-message reminders when it ends. Timer data is stored locally in `data/timers.json`.

## Setup

1. Create a Discord application and bot in the Discord Developer Portal.
2. Copy `.env.example` to `.env`, then set `DISCORD_TOKEN` and `CLIENT_ID`.
3. Invite the bot with the `bot` and `applications.commands` scopes. It needs View Channels, Send Messages, Embed Links, and Read Message History for the setup channel. `/setup` checks for Manage Server. The bot sends reminder DMs after a timer ends, subject to each recipient's Discord DM settings.
4. Install and start:

   ```sh
   npm ci
   npm start
   ```

The bot registers `/setup` in every server it joins and registers `/timer` globally at startup. Global command updates may take up to an hour. `/setup` posts a timer button in the current channel. `/timer` opens the timer form directly.

## Timer input

Durations accept a bare number as minutes or units such as `1h 30m`, `45 min`, and `2h 5s`. Each timer is private to its creator through direct messages. Keep the `data/` directory private because it contains Discord user and channel IDs.

## Checks

Run `node --check index.js` and `node --check duration.js`. Check the duration parser offline with:

```sh
node -e "const d=require('./duration'); if(d.parseDuration('90')!==5400000) process.exit(1); console.log(d.formatDuration(5400000))"
```