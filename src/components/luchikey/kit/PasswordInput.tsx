import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FIELD_CLASS } from "./fieldStyles";
import { IconCircleButton } from "./IconCircleButton";

type PasswordInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "onChange" | "value"
> & {
  value: string;
  onValueChange: (value: string) => void;
};

/**
 * 密码框：右边一个眼睛按钮切换显示 / 隐藏（和登录页一样）。`autoComplete` 由调用方给：
 * 当前密码 `current-password`，新设的密码 `new-password`。
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ value, onValueChange, className, ...props }, ref) {
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);
    return (
      <div className="relative">
        <Input
          ref={ref}
          {...props}
          type={visible ? "text" : "password"}
          spellCheck={false}
          className={cn(FIELD_CLASS, "pe-11", className)}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        />
        <span className="absolute inset-y-0 end-0.5 flex items-center">
          <IconCircleButton
            variant="ghost"
            icon={visible ? EyeOff : Eye}
            disabled={props.disabled}
            aria-pressed={visible}
            aria-label={
              visible
                ? t("luchikey.login.hidePassword")
                : t("luchikey.login.showPassword")
            }
            onClick={() => setVisible((shown) => !shown)}
          />
        </span>
      </div>
    );
  },
);
