import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { roles, type UserRole } from "@/lib/users-api";

export function RoleSelect({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: UserRole;
  onChange: (role: UserRole) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const role = roles.find((role) => role === next);
        if (role) onChange(role);
      }}
      disabled={disabled}
    >
      <SelectTrigger aria-label={label} className="min-w-40">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {roles.map((role) => (
          <SelectItem key={role} value={role}>
            {role.replaceAll("_", " ")}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
