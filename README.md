# 思考时歌唱 · dsh-thinking-sound

让你的智能体能够在思考与工作时唱歌！

Let your agent sing while it thinks and works.

## 安装 · Install

在 DSH 的「插件」面板中安装。被插件市场收录后，可直接在 dsh-market 里搜索 **Sound Set**。

Install from the DSH Plugins panel. Once the plugin is listed in the market, search for **Sound Set**.

## 设置入口 · Where

左侧「插件」→「思考时歌唱」→ 配置区。
Plugins → Thinking song → configuration.

## 要点 · Notes

- 内置音频随包发布；也可以上传自己的 MP3 / WAV（≤ 25 MB）。
- 视频挂件默认开启。播放音频时页面上出现一个视频挂件，随声音一起淡入淡出；可以用鼠标拖动，松手即保存位置，下次打开回到原处。大小按窗口百分比缩放，位置、视频、左右/上下翻转、播放速度（0.25×–3.00×，不影响背景音频）都在设置页可调，也可以上传自己的 MP4 / WebM。
- 对话左侧有一条随音频跳动的频谱，默认白色、70% 不透明度、最高占窗口高度的 16%，颜色与高度都可在设置页调整。
- 一轮结束按设置淡出或直接停止；等待你答复时默认淡出暂停、答复后淡入续播。
- 只跟随你当前打开的那个会话，后台会话与子代理不出声。
- 设置与音频都保存在本机 `<dsh home>/thinking-sound/`，重启不丢。
- 浏览器要求页面先产生过一次用户手势（发送消息即算），否则首次自动播放会被拦截。

- The built-in clip ships with the plugin; upload your own MP3 / WAV (≤ 25 MB) if you prefer.
- The video widget is on by default. It appears while the clip plays, fades with the sound, and can be dragged; the spot is saved and restored next launch. Its size is a share of the window, and position, video, both flips, and playback speed (0.25×–3.00×, audio unaffected) are adjustable in the settings page, which also accepts your own MP4 / WebM.
- A spectrum strip beside the conversation moves with the clip: white at 70% opacity, capped at 16% of the window height by default, with the colour and cap adjustable.
- A finished turn fades out or cuts, as configured; while the agent waits for your reply the sound pauses and fades back in afterwards.
- Only the Session you have open is heard; background Sessions and subagents stay silent.
- Settings and audio live in `<dsh home>/thinking-sound/` and survive a restart.
- Browsers need one prior user gesture on the page (sending a message counts), otherwise the first automatic play is blocked.
