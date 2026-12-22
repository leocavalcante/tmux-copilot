# tmux-copilot

Run interactive GitHub Copilot CLI tasks in separate tmux windows and see which tmux sessions are doing Copilot work.

- [`copilot-plugin/`](copilot-plugin) ships the Copilot CLI extension that adds session tools and publishes pane activity.
- [`tmux-plugin/`](tmux-plugin) renders session and window activity in the tmux status bar. It doesn't start Copilot or enable the extension.

## Prerequisites

- A local tmux session, with `tmux` and `copilot` on `PATH`.
- GitHub Copilot CLI with support for experimental extensions. Run it inside tmux to use the session tools and record activity.

## Install the tmux plugin

With [TPM](https://github.com/tmux-plugins/tpm), add this before TPM's initialization line in `~/.tmux.conf`:

```tmux
set -g @plugin 'leocavalcante/tmux-copilot'
```

Run `tmux source-file ~/.tmux.conf`, then press Prefix followed by uppercase `I` to install the plugin. TPM loads the root `tmux-copilot.tmux` entry point, which delegates to `tmux-plugin/`.

Without TPM, add `run-shell '/absolute/path/to/tmux-copilot/tmux-plugin/tmux-copilot.tmux'` to `~/.tmux.conf` and reload it.

## Install the Copilot CLI plugin

Register this repository as a [Copilot CLI plugin marketplace](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-finding-installing) and install its plugin:

```sh
copilot plugin marketplace add leocavalcante/tmux-copilot
copilot plugin install tmux-copilot@tmux-copilot
```

If you previously installed a personal copy of this extension in `~/.copilot/extensions/`, disable or remove that copy to avoid loading it twice. Start Copilot inside tmux from any working directory:

```sh
copilot --experimental
```

When prompted, trust the folder and approve the extension launch. Use `/extensions manage` to check that `tmux-copilot:copilot-tmux` is running.

## Use the Copilot session tools

Ask Copilot to list sessions, start a task in a new tmux window, or resume a saved session by ID. These are tools Copilot calls, not commands you type at the shell:

| Tool | What it does |
| --- | --- |
| `copilot_tmux_list_sessions` | Lists tmux sessions on the current server and up to 100 recent saved local Copilot sessions. |
| `copilot_tmux_start_session` | Starts `copilot --experimental -i` in a new window of the current tmux session, using the current Copilot working directory or an absolute directory you specify. |
| `copilot_tmux_resume_session` | Resumes a recent saved session in its recorded directory. Use the saved ID or a unique prefix of at least four characters. |
| `copilot_tmux_close_session` | Sends `/exit` to a tracked session. It requires the exact ID and explicit confirmation, and refuses if the pane is marked busy. Only use it after confirming the child is done and isn't waiting for input. Saved history remains available to resume. |

New and resumed windows open in the background without switching away from your current pane. Use tmux's window chooser (Prefix, then `w` by default) to switch to one and respond to any prompts.

The start tool asks the new session to report progress, completion, blockers, and requests for input back to the parent. Those reports require Copilot CLI peer messaging to be enabled in both sessions (`/settings sessionManagementTools.enabled on`); the extension supplies the instructions, not the messaging transport. After reporting completion, a child waits idle for its parent to close it with `copilot_tmux_close_session`. Enable and approve the extension in each session where you want activity tracked; starting or resuming a session doesn't bypass trust or launch prompts.

## Read the tmux status bar

The plugin uses one status row: windows on the left and sessions on the right. Existing status-left and status-right widgets (such as a duplicate window title, battery, date, and time) are hidden without changing those options. It preserves tmux's native window list and prepends activity indicators to its existing window formats. The session list uses tmux's native formats, so the highlighted session updates as soon as you switch. The global status refresh interval defaults to two seconds and controls how often session dots are recalculated. The plugin leaves `status-position` unchanged and requires a status format containing tmux's standard status-left and status-right sections. To change the interval, set a positive integer in seconds before loading the plugin:

```tmux
set -g @tmux-copilot-status-interval 5
```

With tmux mouse mode enabled (`set -g mouse on`), click a session name or its activity dot to switch to that session. Window clicks keep their native tmux behavior. The plugin does not change your mouse setting or bindings.

- **Pulsing magenta dot before a session name:** At least one pane in that tmux session is marked as running a foreground Copilot turn.
- **Pulsing magenta dot before a window name:** At least one pane in that tmux window is marked as running a foreground Copilot turn.
- **Red dot:** Copilot is waiting for you: an `ask_user` question, a permission prompt, an information request, a plan approval, a `sudo`/`ssh`/`git` password prompt, or another prompt that blocks the session. It takes priority over other activity in the same window, and in the session when no window has an unread completion.
- **Pulsing blue dot:** Copilot is compacting the conversation history. It takes priority over working.
- **Solid blue dot:** A Copilot turn finished in a window you weren't viewing. Enter that window to clear its notification. Unread completions take priority in the session indicator: the session keeps its blue dot until all its ready windows have been visited, then falls back to waiting, compacting, or working in that order. Within a window, waiting, compacting, and working still take priority over ready notifications from other panes.
- **No dot:** No pane reports activity or an unread completion. Copilot may be idle or running without the extension.
- **Bold aqua name:** The tmux session you're viewing, whether or not it's busy.

Working and compacting use Copilot CLI's six-frame pulse (`● ◉ ◎ ○ ◎ ◉`), advancing every 90 milliseconds, independently of the status refresh interval. Working alternates the terminal's normal and bright magenta on the CLI's color cycle; compacting uses terminal blue. These follow the CLI's default ANSI theme colors, not custom CLI themes or its true-color contrast adjustments. Both indicators share the same animation clock; they are not phase-locked to individual CLI processes. Waiting stays solid red. The animation uses tmux's native delayed commands, without a shell process per frame, and pauses when no clients are attached or no windows need it. Working windows keep pulsing even when an unread completion overrides their session indicator.

The status bar can run without the extension, but only sessions loading the extension write Copilot activity markers. The marker shows working when a prompt is submitted or the last open prompt is resolved, compacting while compaction runs, and red while a password prompt from `sudo -A`, `ssh`, or `git` is open (checked every second during a turn). When the turn ends, an unseen window becomes ready; a window already displayed by any tmux client clears immediately. Keyboard navigation, mouse clicks, switching sessions, and attaching a client acknowledge the window you enter. Starting another turn replaces its ready marker. Normal exit and startup clear the current pane's markers. The bar doesn't track terminal output, shell jobs, or every process in a window.

## Show activity dots in SessionX

[tmux-sessionx](https://github.com/omerxx/tmux-sessionx) has no hook for formatting its session list, so tmux-copilot ships a launcher that runs SessionX with the same session dots as the status bar, after each name (for example, `api  ●`). SessionX ignores text after two spaces when switching, previewing, renaming, or killing a session, so its keys keep working. Rebind the SessionX key to the launcher **after** TPM's initialization line in `~/.tmux.conf`, because SessionX binds its key when TPM loads it:

```tmux
run '~/.tmux/plugins/tpm/tpm'
bind-key s run-shell '~/.tmux/plugins/tmux-copilot/tmux-plugin/scripts/sessionx'
```

Use the key from `@sessionx-bind` (default `O`), add `-n` to `bind-key` if you set `@sessionx-prefix off`, and adjust the script path if you installed tmux-copilot without TPM. The launcher finds SessionX in `$TMUX_PLUGIN_MANAGER_PATH`, `~/.tmux/plugins`, or `~/.config/tmux/plugins`; pass the path to its `scripts/sessionx.sh` as an argument if it lives elsewhere. The tmux-copilot plugin must be loaded for the dots to appear.

Dots are rendered from `@tmux-copilot-session-activity`, so they use the same colors (including any theme overrides) as the status bar. They're a snapshot taken when the list loads or reloads (after killing or renaming a session, or going back to the session list); working and compacting dots don't animate. SessionX's git-branch mode replaces the list as branches resolve, and those updates don't include dots. The launcher only changes `PATH` for the SessionX process: shims for `fzf` and `fzf-tmux` decorate the list and SessionX's reload commands, then run the real programs.

## License

Released under the [MIT License](LICENSE). Review the extension code and permission prompts before enabling it.

Run the tests with `npm test` (requires Node.js, npm, and tmux).
