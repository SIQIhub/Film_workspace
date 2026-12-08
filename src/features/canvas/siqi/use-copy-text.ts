import { message } from "antd";
import { writeTextToClipboard } from "../clipboard/clipboardIO";

export function useCopyText() {
    return async (text: string, successText = "已复制") => {
        try {
            await writeTextToClipboard(text);
            void message.success(successText);
        } catch {
            void message.error("复制失败");
        }
    };
}
