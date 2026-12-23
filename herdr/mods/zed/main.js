import { View, div } from "gpui-kit";
import { checking, closeOverlay, focused, notify, props, theme } from "herdr";
import { gitRoot, openInZed } from "./open.js";

export default class OpenInZed extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      try {
        const folder = focused()?.cwd;
        if (!folder) throw new Error("The focused pane has no folder.");
        await openInZed((await gitRoot(folder)) ?? folder);
      } catch (error) {
        notify({ title: "Open in Zed", body: error.message ?? String(error), level: "error" });
      }
      // Closing cancels this task, so it comes last.
      closeOverlay(props().overlay);
    });
  }

  render() {
    const t = theme();
    return div().size_full().px(10).py(7).bg(t.popover).text_size(12.8).text_color(t.muted).child("Opening in Zed…");
  }
}
