import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export interface BatchReceiptItem {
  id: string;
  name: string;
  message?: string;
}
export interface ModelBatchReceipt {
  label: string;
  changed: BatchReceiptItem[];
  missing: BatchReceiptItem[];
  failed: BatchReceiptItem[];
}

/** FB-05：批量回执在页内保留成功项、失败/缺失项与原因，直到用户主动关闭。 */
export function BatchReceiptAlert({
  receipt,
  onDismiss,
}: {
  receipt: ModelBatchReceipt;
  onDismiss: () => void;
}) {
  const partial = receipt.failed.length + receipt.missing.length > 0;
  return (
    <Alert
      variant={partial ? "warning" : "success"}
      role="status"
      data-slot="batch-receipt"
      className="mb-2"
    >
      <AlertTitle>
        {receipt.label}回执：成功 {receipt.changed.length} 个
        {receipt.failed.length > 0 ? "，被拒绝 " + receipt.failed.length + " 个" : ""}
        {receipt.missing.length > 0 ? "，已不存在 " + receipt.missing.length + " 个" : ""}
      </AlertTitle>
      <AlertDescription>
        {receipt.changed.length > 0 ? (
          <p>成功对象：{receipt.changed.map((item) => item.name).join("、")}</p>
        ) : null}
        {partial ? (
          <ul className="mt-1 list-disc pl-4">
            {receipt.failed.map((item) => (
              <li key={"failed-" + item.id}>
                {item.name}：被拒绝 — {item.message ?? "未知原因"}（已保留勾选，可修正后重试）
              </li>
            ))}
            {receipt.missing.map((item) => (
              <li key={"missing-" + item.id}>
                {item.name}：已不存在或不在当前范围（已保留勾选供核对）
              </li>
            ))}
          </ul>
        ) : null}
        <Button variant="ghost" size="sm" className="mt-1" onClick={onDismiss}>
          关闭回执
        </Button>
      </AlertDescription>
    </Alert>
  );
}
