import { Link } from "react-router-dom";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * 新建上游的保存结果不确定：此时还没有服务端 id，不能发详情 GET，也没有幂等键可自动重放。
 * 本组件只做诚实提示与显式人工处置：保留本页草稿/明文与保存锁，直到用户明确放弃。
 */
export function NewUpstreamUncertainAlert({
  title,
  onAbandon,
}: {
  title: string;
  onAbandon: () => void;
}) {
  return (
    <Alert variant="warning" role="alert" data-slot="new-upstream-uncertain-manual">
      <AlertTitle>{title}：新建结果不确定，无法自动核对</AlertTitle>
      <AlertDescription>
        <p>
          这次新建请求没有拿到明确响应，服务端<strong>可能已经创建</strong>该上游，也可能没有。
          因为还没有服务端 ID，本页不能自动取回核对，也不会按名称猜测或自动重放保存。
        </p>
        <p className="mt-1">
          已填写的表单、草稿与全部密钥明文仍保留在本页内存，保存保持锁定。请勿刷新或关闭本页；
          可在新标签打开上游渠道列表，人工核对是否已出现这次新建的上游。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link to="/upstreams" target="_blank" rel="noopener noreferrer">
              在新标签打开上游列表核对
            </Link>
          </Button>
          <Button variant="ghost" size="sm" onClick={onAbandon}>
            放弃草稿并解锁
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
