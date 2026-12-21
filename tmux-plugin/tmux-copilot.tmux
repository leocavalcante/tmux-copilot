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
session_dot='#{?@copilot_session_busy,#[fg=#{?#{==:#{@copilot_session_busy},waiting},#dc322f,#{?#{==:#{@copilot_session_busy},compacting},#6c71c4,#b58900}}]●#[default] ,}'
session_separator='#{?loop_last_flag,,  }'
session_list="#{S/n:$session_dot#{session_name}$session_separator,$session_dot#[fg=#83a598]#[bold]#{session_name}#[default]$session_separator}"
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
session_content=" #($quoted_script)$session_list "
right_with_left="#[push-default]#[#{E:status-left-style}]$left_content#[pop-default] $right_content"
before_left=${base_status_format%%"$left_content"*}
after_left=${base_status_format#*"$left_content"}
before_right=${after_left%%"$right_content"*}
after_right=${after_left#*"$right_content"}
combined_format="#{@tmux-copilot-single-row}$before_left$session_content$before_right$right_with_left$after_right"

tmux set-option -g @tmux-copilot-base-status-format "$base_status_format"
tmux set-option -g status on
tmux set-option -g status-interval "$interval"
tmux set-option -g status-justify centre
tmux set-option -g 'status-format[0]' "$combined_format"

window_activity_format='#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#dc322f,#{?#{==:#{@copilot_window_busy},compacting},#6c71c4,#b58900}}]●#[default] ,}'
legacy_window_activity_prefixes='#{?@copilot_window_busy,#[fg=#fabd2f]●#[default] ,}
#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#fabd2f}]●#[default] ,}
#{?@copilot_window_busy,#[fg=#{?#{==:#{@copilot_window_busy},waiting},#fb4934,#{?#{==:#{@copilot_window_busy},compacting},#d3869b,#fabd2f}}]●#[default] ,}'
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
		current_format=${current_format#"$legacy_prefix"}
	done <<EOF
$legacy_window_activity_prefixes
EOF
	current_format=${current_format%"$legacy_window_activity_suffix"}
	case $current_format in
		*@copilot_window_busy*) ;;
		*) current_format=$(format_window_activity "$current_format") ;;
	esac
	tmux set-option -g "$option" "$current_format"
}

prepend_window_activity_format window-status-format '#I:#W#F'
prepend_window_activity_format window-status-current-format '#I:#W#F'
