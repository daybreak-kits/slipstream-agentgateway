import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * W16 票 142：一次性密钥弹窗关闭前的确认（规范 10.3）。
 *
 * 明文只显示这一次，关闭即永久丢失；没点过「复制」就关闭属于不可逆操作，
 * 必须二次确认。Radix Dialog 走 Portal、SSR 不落 DOM，这里按源码契约钉住接线：
 *   1. 关闭按钮、Esc、遮罩三条路径都汇到同一个 requestClose，没有直连 onClose 的旁路；
 *   2. 只有复制成功才置「已复制」，失败分支不置；
 *   3. 未复制时确认文案写明关闭后无法再次查看；
 *   4. 重新打开或换了一份明文，重新从「未复制」算起。
 */
const source = readFileSync(new URL("./one-time-secret-dialog.tsx", import.meta.url), "utf8");

describe("一次性密钥弹窗的关闭确认（票 142）", () => {
  it("三条关闭路径（关闭按钮、Esc、遮罩）都走同一个守卫", () => {
    // Dialog 的 onOpenChange 收 Esc、遮罩点击与右上角关闭；页脚按钮也走 requestClose。
    expect(source).toMatch(/onOpenChange=\{[\s\S]*?requestClose\(\)/);
    expect(source).toMatch(/onClick=\{requestClose\}/);
    // 直连 onClose 会绕过确认：两处都不许出现。
    expect(source).not.toMatch(/onClick=\{onClose\}/);
    expect(source).not.toMatch(/onOpenChange=\{[^}]*onClose\(\)/);
  });

  it("只有复制成功才置「已复制」，没复制过时关闭先问一句", () => {
    expect(source).toMatch(/dirty: !copied/);
    expect(source).toMatch(/if \(ok\) \{[\s\S]{0,200}setCopied\(true\)/);
    // 失败分支不置位：全文件只允许出现一次 setCopied(true)。
    expect(source.match(/setCopied\(true\)/g) ?? []).toHaveLength(1);
  });

  it("确认文案写明关闭后无法再次查看，按钮写动词", () => {
    expect(source).toContain("关闭后将无法再次查看这个密钥，确定关闭？");
    expect(source).toMatch(/confirmLabel: "关闭"/);
  });

  it("重新打开或换了一份明文，重新从「未复制」算起", () => {
    expect(source).toMatch(/setCopied\(false\)/);
    expect(source).toMatch(/\[open, secret\]/);
  });
});
