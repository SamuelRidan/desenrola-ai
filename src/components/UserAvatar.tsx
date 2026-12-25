import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getInitials, USER_COLORS } from "@/hooks/useProfiles";
import { cn } from "@/lib/utils";

interface UserAvatarProps {
  name: string;
  avatarUrl?: string | null;
  colorScheme?: { bg: string; text: string };
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
  fallbackClassName?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps["size"]>, { root: string; text: string }> = {
  xs: { root: "w-5 h-5", text: "text-[9px]" },
  sm: { root: "w-6 h-6", text: "text-[10px]" },
  md: { root: "w-9 h-9", text: "text-xs" },
  lg: { root: "w-11 h-11", text: "text-sm" },
};

export default function UserAvatar({
  name,
  avatarUrl,
  colorScheme = USER_COLORS[0],
  size = "sm",
  className,
  fallbackClassName,
}: UserAvatarProps) {
  const s = SIZE_CLASSES[size];
  return (
    <Avatar className={cn(s.root, "shrink-0 border border-black/5", className)}>
      {avatarUrl ? <AvatarImage src={avatarUrl} alt={name} className="object-cover" /> : null}
      <AvatarFallback
        className={cn(
          "font-bold",
          s.text,
          colorScheme.bg,
          colorScheme.text,
          fallbackClassName
        )}
      >
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
