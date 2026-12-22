# Agent Usage

Small always-on-top window and tray icon showing how much of each plan you have used (Claude, ChatGPT/Codex and Grok) and what your Claude Code sessions are doing.

It asks each vendor's own command-line tool, so install and sign in to the ones you use (`claude auth login`, `codex login`, `grok login`). It does not read tokens, cookies or conversations. Limits refresh every 10 minutes.

## Agents

Only agents whose command-line tool is on this computer are shown. In Settings (the gear, or the tray icon) › Agents you can untick one, or add one that was not found by pointing to its tool.

## Sessions

Each open Claude Code session has a line under Claude: working, idle, or needs you (for example, to allow something). It is checked every 10 seconds while the window is visible, and shows only the session's name and status. A session that ends its turn with a question in plain text may show as idle.

Names are readable by anyone who sees your screen, so hide the window before sharing it. Codex and Grok sessions are not shown.

## Themes

Settings › Theme has System (light or dark, like your desktop), Cyberpunk and Machine God.

![The three themes, with sample numbers and session names](preview.png)

**Make your own…** copies the current theme to a file of yours and opens its folder. A theme is one CSS file with its colours at the top, and can change anything, including the shape of the window. Every `.css` file in that folder shows up in the menu; pick it again after an edit to see the change. Pictures and fonts can sit next to the file. Themes cannot reach the internet.

On Linux, cut-out shapes need a desktop with compositing.

## Develop

    npm install
    npm start        # run
    npm test
    npm run dist     # package for this system; add -- --win --x64 or -- --linux --x64 for others

Limits are those of the coding plans. Message counts in the ChatGPT and Grok chat apps are not available from any CLI.
To support another agent, add one entry to `agents` in `usage.js`.
