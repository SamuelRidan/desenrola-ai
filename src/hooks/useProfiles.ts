import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface ProfileItem {
  user_id: string;
  full_name: string;
  avatar_url: string | null;
}

export const USER_COLORS = [
  { bg: "bg-violet-500/15", text: "text-violet-600", border: "border-violet-500/25", ring: "ring-violet-500/20", barBg: "bg-violet-500" },
  { bg: "bg-sky-500/15", text: "text-sky-600", border: "border-sky-500/25", ring: "ring-sky-500/20", barBg: "bg-sky-500" },
  { bg: "bg-amber-500/15", text: "text-amber-600", border: "border-amber-500/25", ring: "ring-amber-500/20", barBg: "bg-amber-500" },
  { bg: "bg-rose-500/15", text: "text-rose-600", border: "border-rose-500/25", ring: "ring-rose-500/20", barBg: "bg-rose-500" },
  { bg: "bg-emerald-500/15", text: "text-emerald-600", border: "border-emerald-500/25", ring: "ring-emerald-500/20", barBg: "bg-emerald-500" },
  { bg: "bg-indigo-500/15", text: "text-indigo-600", border: "border-indigo-500/25", ring: "ring-indigo-500/20", barBg: "bg-indigo-500" },
];

export type UserColorScheme = (typeof USER_COLORS)[number];

export function getInitials(name: string): string {
  return (name || "")
    .split(" ")
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase() || "U";
}

export function useProfiles(enabled = true) {
  const query = useQuery({
    queryKey: ["all-profiles"],
    queryFn: async (): Promise<ProfileItem[]> => {
      const res = await supabase
        .from("profiles")
        .select("user_id, full_name, avatar_url")
        .order("full_name");

      if (res.error) {
        const fallback = await supabase
          .from("profiles")
          .select("user_id, full_name")
          .order("full_name");
        return (fallback.data ?? []).map((p) => ({
          user_id: p.user_id,
          full_name: p.full_name,
          avatar_url: null,
        }));
      }

      return (res.data ?? []).map((p) => ({
        user_id: p.user_id,
        full_name: p.full_name,
        avatar_url: p.avatar_url ?? null,
      }));
    },
    enabled,
  });

  const profiles = useMemo(() => query.data ?? [], [query.data]);

  const profileMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of profiles) {
      map[p.user_id] = p.full_name;
    }
    return map;
  }, [profiles]);

  const avatarMap = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const p of profiles) {
      map[p.user_id] = p.avatar_url;
    }
    return map;
  }, [profiles]);

  const userColorMap = useMemo(() => {
    const map: Record<string, UserColorScheme> = {};
    profiles.forEach((p, i) => {
      map[p.user_id] = USER_COLORS[i % USER_COLORS.length];
    });
    return map;
  }, [profiles]);

  return {
    ...query,
    profiles,
    profileMap,
    avatarMap,
    userColorMap,
  };
}
