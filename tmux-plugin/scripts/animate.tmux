if-shell -F '#{&&:#{S:#{?session_attached,1,}},#{S:#{W:#{?#{||:#{==:#{@copilot_window_busy},1},#{==:#{@copilot_window_busy},compacting}},1,}}}}' {
	set-option -gF @tmux-copilot-animation-frame '#{e|m:#{e|+:#{@tmux-copilot-animation-frame},1},42}'
	run-shell -bCd 0.09 'source-file -F "#{@tmux-copilot-animation-script}"'
} {
	run-shell -bCd 1 'source-file -F "#{@tmux-copilot-animation-script}"'
}
