import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/notify";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

interface OneTimeSecretDialogProps {
  open: boolean;
  title: string;
  /** 一次性警示文案：如「此密码仅显示一次」/「关闭后不再展示，请立即复制保存」 */
  description: string;
  secret: string;
  onClose: () => void;
}

/**
 * 一次性明文展示（ADR-019/ADR-023）：创建用户的 initial_password、
 * 重置密钥的新明文共用同一个弹窗形态——大号等宽字 + 复制 + 仅显示一次警示。
 * 关闭即失效，前端不缓存明文；footer 只有复制与关闭两个同尺寸按钮（票13，
 * 复制可重复点击，不设第二个复制入口）。
 *
 * 票 142：没点过复制就关闭会永久丢掉明文，属不可逆操作（规范 10.3）。
 * 关闭按钮、Esc、遮罩三条路径都汇到 requestClose：未复制时先问一句，
 * 复制成功过（已复制置位）则直接关闭。复用弹窗草稿守卫，不另写一套确认框。
 */
export function OneTimeSecretDialog({
  open,
  title,
  description,
  secret,
  onClose,
}: OneTimeSecretDialogProps) {
  // 只记「复制成功过」这一个布尔值，不存明文。
  const [copied, setCopied] = useState(false);
  // 重新打开或换了一份明文，重新从「未复制」算起。
  useEffect(() => {
    if (!open || !secret) return;
    setCopied(false);
  }, [open, secret]);

  const copy = async () => {
    // W6 票 13 契约：复制可重复点击、弹窗不缓存明文——不加 pending 态，
    // 只在剪贴板写入成功后提示「已复制」，失败 toast 明确错误。
    const ok = await copyText(secret);
    if (ok) {
      setCopied(true);
      toast.success("已复制");
    } else {
      toast.error("复制失败", {
        description: "浏览器剪贴板不可用或未授权，请手动抄录下方明文。",
      });
    }
  };

  const { requestClose, confirmNode } = useDialogDraftGuard({
    dirty: !copied,
    onClose,
    title: "关闭后将无法再次查看这个密钥，确定关闭？",
    description: "这个密钥只显示这一次，关闭后无法再次获取。",
    confirmLabel: "关闭",
  });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="break-all rounded-md border border-border bg-surface-2 p-3 font-mono text-base text-title tnum">
              {secret}
            </p>
          </DialogBody>
          <DialogFooter>
            <Button onClick={copy}>复制</Button>
            <Button variant="ghost" onClick={requestClose}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmNode}
    </>
  );
}
