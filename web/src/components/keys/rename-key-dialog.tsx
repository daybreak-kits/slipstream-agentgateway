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
import { Input } from "@/components/ui/input";
import { SAVE_PENDING_LABEL } from "@/lib/save-feedback";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { Label } from "@/components/ui/label";

interface RenameKeyDialogProps {
  open: boolean;
  /** 当前名称，null = 未选中行（弹窗关闭） */
  keyName: string | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}

/** 重命名连接密钥（控制台元数据，不影响基座网关）。 */
export function RenameKeyDialog({
  open,
  keyName,
  pending,
  onClose,
  onSubmit,
}: RenameKeyDialogProps) {
  const [name, setName] = useState("");

  const isOpen = open && keyName !== null;
  useEffect(() => {
    if (isOpen) setName(keyName ?? "");
  }, [isOpen, keyName]);

  // 改了名称后 Esc/「取消」先确认放弃。
  const guard = useDialogDraftGuard({
    dirty: name.trim() !== "" && name.trim() !== keyName,
    onClose,
    description: "重命名弹框里已改的名称不会保存，关闭后将丢失。",
  });

  const submit = () => {
    const cleaned = name.trim();
    if (cleaned.length === 0 || cleaned === keyName) return;
    onSubmit(cleaned);
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent className="max-w-sm" onSubmit={submit} submitDisabled={pending}>
          <DialogHeader>
            <DialogTitle>重命名密钥</DialogTitle>
            <DialogDescription>名称只用于控制台展示，可随时再改。</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="rename-key-name">密钥名称</Label>
              <Input
                id="rename-key-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={255}
                disabled={pending}
                autoComplete="off"
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose} disabled={pending}>
              取消
            </Button>
            <Button onClick={submit} disabled={pending || name.trim().length === 0}>
              {pending ? SAVE_PENDING_LABEL : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
