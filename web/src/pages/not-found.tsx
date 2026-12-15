import { SearchX } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";

export function NotFoundPage() {
  const location = useLocation();
  return (
    <div className="grid min-h-[60vh] place-items-center">
      <Empty
        icon={SearchX}
        title="没有这个页面"
        description={
          <>
            <span className="block break-all font-mono text-2xs">{location.pathname}</span>
            地址可能写错，或该页面尚未上线。
          </>
        }
        action={
          <div className="flex items-center justify-center gap-2">
            <Button asChild size="sm">
              <Link to="/">返回快速上手</Link>
            </Button>
            <Button asChild variant="secondary" size="sm">
              <Link to="/dashboard">查看看板</Link>
            </Button>
          </div>
        }
      />
    </div>
  );
}
