import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useProfiles, USER_COLORS } from "@/hooks/useProfiles";
import { useIsMobile } from "@/hooks/use-mobile";
import UserAvatar from "@/components/UserAvatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Camera, Loader2, Trash2 } from "lucide-react";

interface UserPhotosDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Quando true, mostra apenas o usuário logado (ex.: clique no próprio perfil na barra lateral). */
  onlySelf?: boolean;
}

/**
 * Redimensiona e recorta a imagem em quadrado (256x256 JPEG) no navegador
 * para upload rápido no celular e carregamento leve nos filtros.
 */
export async function resizeAvatarImage(file: File, size = 256): Promise<Blob> {
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }

      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

      canvas.toBlob(
        (blob) => resolve(blob || file),
        "image/jpeg",
        0.86
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}

export async function uploadAvatarAndSaveProfile(params: {
  targetUserId: string;
  targetFullName: string;
  currentUserId: string;
  isAdmin: boolean;
  file: File | null; // null = remover foto
}): Promise<string | null> {
  const { targetUserId, targetFullName, currentUserId, isAdmin, file } = params;

  let publicUrl: string | null = null;

  if (file) {
    const processed = await resizeAvatarImage(file, 256);
    const filePath = `${targetUserId}-${Date.now()}.jpg`;
    const { error: uploadError } = await supabase.storage
      .from("avatars")
      .upload(filePath, processed, { contentType: "image/jpeg", upsert: true });

    if (uploadError) throw uploadError;

    const { data } = supabase.storage.from("avatars").getPublicUrl(filePath);
    publicUrl = data.publicUrl;
  }

  // Se for o próprio usuário logado, atualiza direto na tabela profiles (permitido pela RLS)
  if (targetUserId === currentUserId) {
    const { error } = await supabase
      .from("profiles")
      .update({ avatar_url: publicUrl })
      .eq("user_id", targetUserId);
    if (error) throw error;
    return publicUrl;
  }

  // Se for Admin alterando foto de outro usuário, usa a Edge Function manage-users
  if (isAdmin) {
    const { data, error } = await supabase.functions.invoke("manage-users", {
      body: {
        action: "update",
        user_id: targetUserId,
        full_name: targetFullName,
        avatar_url: publicUrl,
      },
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return publicUrl;
  }

  throw new Error("Sem permissão para alterar a foto de outro usuário.");
}

export default function UserPhotosDialog({ open, onOpenChange, onlySelf = false }: UserPhotosDialogProps) {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const { user, role, refreshProfile } = useAuth();
  const isAdmin = role === "admin";
  const { profiles, userColorMap } = useProfiles(open);

  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [activeTarget, setActiveTarget] = useState<{ user_id: string; full_name: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const visibleProfiles =
    isAdmin && !onlySelf
      ? profiles
      : profiles.filter((p) => p.user_id === user?.id);

  const triggerFilePicker = (target: { user_id: string; full_name: string }) => {
    setActiveTarget(target);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeTarget || !user) return;

    if (!file.type.startsWith("image/")) {
      toast.error("Selecione um arquivo de imagem.");
      return;
    }

    setSavingUserId(activeTarget.user_id);
    try {
      await uploadAvatarAndSaveProfile({
        targetUserId: activeTarget.user_id,
        targetFullName: activeTarget.full_name,
        currentUserId: user.id,
        isAdmin,
        file,
      });

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["all-profiles"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
        activeTarget.user_id === user.id ? refreshProfile() : Promise.resolve(),
      ]);

      toast.success(`Foto de ${activeTarget.full_name.split(" ")[0]} atualizada!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Erro ao enviar foto: " + msg);
    } finally {
      setSavingUserId(null);
      setActiveTarget(null);
    }
  };

  const handleRemovePhoto = async (target: { user_id: string; full_name: string }) => {
    if (!user) return;
    setSavingUserId(target.user_id);
    try {
      await uploadAvatarAndSaveProfile({
        targetUserId: target.user_id,
        targetFullName: target.full_name,
        currentUserId: user.id,
        isAdmin,
        file: null,
      });

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["all-profiles"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
        target.user_id === user.id ? refreshProfile() : Promise.resolve(),
      ]);

      toast.success(`Foto de ${target.full_name.split(" ")[0]} removida.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error("Erro ao remover foto: " + msg);
    } finally {
      setSavingUserId(null);
    }
  };

  const title = isAdmin && !onlySelf ? "Fotos das Pessoas" : "Minha Foto de Perfil";
  const description =
    isAdmin && !onlySelf
      ? "Adicione fotos para identificar rapidamente quem comprou em cada lançamento."
      : "Sua foto aparecerá nos filtros e nos seus lançamentos da fatura.";

  const content = (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />

      <div className="divide-y divide-border rounded-xl border border-border bg-card overflow-hidden max-h-[60vh] overflow-y-auto">
        {visibleProfiles.map((p, idx) => {
          const colors = userColorMap[p.user_id] || USER_COLORS[idx % USER_COLORS.length];
          const isSaving = savingUserId === p.user_id;
          return (
            <div key={p.user_id} className="flex items-center justify-between gap-3 p-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => triggerFilePicker(p)}
                  disabled={isSaving}
                  className="relative group rounded-full focus:outline-none"
                  title="Trocar foto"
                >
                  <UserAvatar
                    name={p.full_name}
                    avatarUrl={p.avatar_url}
                    colorScheme={colors}
                    size="lg"
                    className={`ring-2 ${colors.ring}`}
                  />
                  <span className="absolute inset-0 rounded-full bg-black/40 text-white opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <Camera className="w-4 h-4" />
                  </span>
                </button>
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">{p.full_name || "Usuário"}</p>
                  <p className="text-xs text-muted-foreground">
                    {p.avatar_url ? "Com foto cadastrada" : "Sem foto — usando iniciais"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={isSaving}
                  onClick={() => triggerFilePicker(p)}
                >
                  {isSaving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <>
                      <Camera className="w-3.5 h-3.5 mr-1.5" />
                      {p.avatar_url ? "Trocar" : "Foto"}
                    </>
                  )}
                </Button>
                {p.avatar_url && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    disabled={isSaving}
                    onClick={() => handleRemovePhoto(p)}
                    title="Remover foto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex justify-end pt-1">
        <Button variant="outline" onClick={() => onOpenChange(false)} className="w-full sm:w-auto">
          Concluir
        </Button>
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[90vh]">
          <DrawerHeader className="text-left pb-2">
            <DrawerTitle className="font-heading flex items-center gap-2 text-base">
              <Camera className="w-5 h-5 text-primary" />
              {title}
            </DrawerTitle>
            <DrawerDescription className="text-xs">{description}</DrawerDescription>
          </DrawerHeader>
          <div className="px-4 pb-6">{content}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading flex items-center gap-2">
            <Camera className="w-5 h-5 text-primary" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {content}
      </DialogContent>
    </Dialog>
  );
}
