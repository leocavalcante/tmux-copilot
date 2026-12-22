#!/bin/sh
set -eu

plugin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
status_script=$plugin_dir/scripts/tmux-session-activity

if [ ! -x "$status_script" ]; then
	printf 'tmux-copilot: missing executable status script: %s\n' "$status_script" >&2
	exit 1
fi

interval=$(tmux show-option -gqv @tmux-copilot-status-interval || :)
interval=${interval:-2}
case $interval in
	*[!0-9]*|0)
		printf 'tmux-copilot: @tmux-copilot-status-interval must be a positive integer\n' >&2
		exit 1
		;;
esac

shell_quote() {
	printf "'"
	printf '%s' "$1" | sed "s/'/'\\\\''/g"
	printf "'"
}

quoted_script=$(shell_quote "$status_script")
visit_window="run-shell -b \"$quoted_script --visit-window #{window_id}\""
for hook in client-session-changed client-attached; do
	tmux set-hook -g "$hook[19761]" "$visit_window"
done
# A window change alone is not a visit in a detached session.
tmux set-hook -g 'session-window-changed[19761]' "if-shell -F '#{session_attached}' { $visit_window }"
tmux set-option -g @tmux-copilot-animation-script "$plugin_dir/scripts/animate.tmux"
tmux set-option -ogq @tmux-copilot-animation-frame 0
tmux set-option -g @tmux-copilot-pulse '#{?#{==:#{e|m:#{@tmux-copilot-animation-frame},6},0},●,#{?#{==:#{e|m:#{@tmux-copilot-animation-frame},6},1},◉,#{?#{==:#{e|m:#{@tmux-copilot-animation-frame},6},2},◎,#{?#{==:#{e|m:#{@tmux-copilot-animation-frame},6},3},○,#{?#{==:#{e|m:#{@tmux-copilot-animation-frame},6},4},◎,◉}}}}}'
tmux set-option -g @tmux-copilot-working-color '#{?#{||:#{<=:#{e|m:#{@tmux-copilot-animation-frame},14},1},#{||:#{&&:#{>=:#{e|m:#{@tmux-copilot-animation-frame},14},6},#{<=:#{e|m:#{@tmux-copilot-animation-frame},14},8}},#{==:#{e|m:#{@tmux-copilot-animation-frame},14},13}}},brightmagenta,magenta}'
activity_format() {
	option=$1
	printf '%s' "#{?$option,#{?#{==:#{${option}},waiting},#[fg=#dc322f]●,#{?#{==:#{${option}},ready},#[fg=blue]●,#[fg=#{?#{==:#{${option}},compacting},blue,#{E:@tmux-copilot-working-color}}]#{E:@tmux-copilot-pulse}}}#[default] ,}"
}
tmux set-option -g @tmux-copilot-session-activity "$(activity_format @copilot_session_busy)"
tmux set-option -g @tmux-copilot-window-activity "$(activity_format @copilot_window_busy)"
session_dot='#{E:@tmux-copilot-session-activity}'
session_separator='#{?loop_last_flag,,  }'
session_range='#[range=session|#{session_id}]'
session_list="#{S/n:$session_range$session_dot#{session_name}#[norange]$session_separator,$session_range$session_dot#[fg=#83a598]#[bold]#{session_name}#[default]#[norange]$session_separator}"
first_status_format=$(tmux show-option -gqv 'status-format[0]')
case $first_status_format in
	*'#{@tmux-copilot-single-row}'*) base_status_format=$(tmux show-option -gqv @tmux-copilot-base-status-format) ;;
	*tmux-session-activity*) base_status_format=$(tmux show-option -gqv 'status-format[1]') ;;
	*) base_status_format=$first_status_format ;;
esac

left_content='#{T;=/#{status-left-length}:status-left}'
right_content='#{T;=/#{status-right-length}:status-right}'
case $base_status_format in
	*"$left_content"*"$right_content"*) ;;
	*)
		printf 'tmux-copilot: unsupported status format; expected status-left and status-right sections\n' >&2
		exit 1
		;;
esac
session_content="#[norange] #{?#($quoted_script),,}$session_list "
before_left=${base_status_format%%"$left_content"*}
after_left=${base_status_format#*"$left_content"}
before_right=${after_left%%"$right_content"*}
after_right=${after_left#*"$right_content"}
combined_format="#{@tmux-copilot-single-row}$before_left$before_right$session_content$after_right"

tmux set-option -g @tmux-copilot-base-status-format "$base_status_format"
tmux set-option -g status on
tmux set-option -g status-interval "$interval"
tmux set-option -g status-justify left
tmux set-option -g 'status-format[0]' "$combined_format"

window_activity_format='#{E:@tmux-copilot-window-activity}'
legacy_window_activity_prefixes='#{?@copilot_window_busy,#[fg=#fabd2f]●#[default] ,}
#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#fabd2f}]●#[default] ,}
#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#{?#{==:#{@copilot_window_busy},compacting},#d3869b,#fabd2f}}]●#[default] ,}
#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#dc322f,#{?#{==:#{@copilot_window_busy},compacting},#6c71c4,#b58900}}]●#[default] ,}'
legacy_window_activity_suffix='#{?@copilot_window_busy, #[fg=#fabd2f]●#[default],}'
format_window_activity() {
	format=$1
	prefix=$(printf '%s\n' "$format" | sed -nE '1s/^((#\[[^]]*\])*)([[:blank:]]+).*/\1\3/p')
	padding=${prefix##*]}
	if [ -n "$padding" ]; then
		# Keep the padding, but put it before the dot when there is activity.
		style=${prefix%"$padding"}
		printf '%s' "#{?@copilot_window_busy,$padding,}$window_activity_format$style#{?@copilot_window_busy,,$padding}${format#"$prefix"}"
	else
		printf '%s' "$window_activity_format$format"
	fi
}

prepend_window_activity_format() {
	option=$1
	default_format=$2
	current_format=$(tmux show-option -gqv "$option" || :)
	current_format=${current_format:-$default_format}
	current_format=${current_format#"$window_activity_format"}
	while IFS= read -r legacy_prefix; do
		case $current_format in
			"$legacy_prefix"*) current_format=${current_format#"$legacy_prefix"} ;;
			*"$legacy_prefix"*)
				current_format=${current_format%%"$legacy_prefix"*}$window_activity_format${current_format#*"$legacy_prefix"}
				;;
		esac
	done <<EOF
$legacy_window_activity_prefixes
EOF
	current_format=${current_format%"$legacy_window_activity_suffix"}
	case $current_format in
		*@copilot_window_busy*|*"$window_activity_format"*) ;;
		*) current_format=$(format_window_activity "$current_format") ;;
	esac
	tmux set-option -g "$option" "$current_format"
}

prepend_window_activity_format window-status-format '#I:#W#F'
prepend_window_activity_format window-status-current-format '#I:#W#F'

tmux if-shell -F '#{!=:#{@tmux-copilot-animation-running},1}' \
	'set-option -g @tmux-copilot-animation-running 1 ; source-file -F "#{@tmux-copilot-animation-script}"'
