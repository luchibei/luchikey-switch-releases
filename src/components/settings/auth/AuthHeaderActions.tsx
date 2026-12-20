import { AuthSectionsControl } from "./AuthSectionsControl";
import { RefreshAllQuotaButton } from "./RefreshAllQuotaButton";
import type { AuthCenterTarget } from "@/lib/api";

interface AuthHeaderActionsProps {
  onHideSection: (target: AuthCenterTarget) => void;
}

export function AuthHeaderActions({ onHideSection }: AuthHeaderActionsProps) {
  return (
    <div className="inline-flex items-center gap-1.5">
      <AuthSectionsControl onHideSection={onHideSection} />
      <span data-tour="auth-refresh" className="inline-flex">
        <RefreshAllQuotaButton />
      </span>
    </div>
  );
}
