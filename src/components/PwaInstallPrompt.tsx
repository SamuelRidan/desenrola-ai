import { useEffect, useState } from "react";
import { Download, MoreVertical, PlusSquare, Share, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePwaInstall } from "@/hooks/usePwaInstall";
import { toast } from "sonner";

export default function PwaInstallPrompt() {
  const {
    isInstalled,
    isIos,
    isMobile,
    isSnoozed,
    manualOpen,
    canNativePrompt,
    triggerInstall,
    dismissPrompt,
  } = usePwaInstall();

  const [readyToAutoShow, setReadyToAutoShow] = useState(false);
  const [installing, setInstalling] = useState(false);

  // Give the page a short moment to settle and let Android Chrome fire `beforeinstallprompt` first
  useEffect(() => {
    if (isInstalled) {
      setReadyToAutoShow(false);
      return;
    }

    const delayMs = canNativePrompt ? 500 : 1200;
    const timer = window.setTimeout(() => {
      setReadyToAutoShow(true);
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [isInstalled, canNativePrompt]);

  if (isInstalled) return null;

  const shouldAutoShow = isMobile && !isSnoozed && readyToAutoShow;
  const isVisible = manualOpen || shouldAutoShow;

  if (!isVisible) return null;

  const iconSrc = `${import.meta.env.BASE_URL || "/"}pwa-192x192.png`;

  const handleInstallClick = async () => {
    setInstalling(true);
    try {
      const outcome = await triggerInstall();
      if (outcome === "accepted") {
        toast.success("Desenrola AI instalado com sucesso!");
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <>
      {manualOpen && (
        <div
          className="fixed inset-0 z-[69] bg-foreground/40 backdrop-blur-[1px] animate-in fade-in duration-200"
          onClick={dismissPrompt}
          aria-hidden="true"
        />
      )}

      <div
        role="dialog"
        aria-label="Instalar aplicativo Desenrola AI"
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] left-3 right-3 sm:left-auto sm:right-5 sm:bottom-5 sm:w-[400px] z-[70] rounded-2xl bg-sidebar text-sidebar-foreground border border-sidebar-border shadow-2xl p-4 animate-in slide-in-from-bottom-4 fade-in duration-300"
      >
        <button
          type="button"
          onClick={dismissPrompt}
          aria-label="Fechar aviso de instalação"
          className="absolute top-3 right-3 p-1.5 rounded-lg text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-start gap-3.5 pr-7">
          <img
            src={iconSrc}
            alt="Ícone Desenrola AI"
            className="w-12 h-12 rounded-xl shrink-0 border border-sidebar-border shadow-md"
          />
          <div className="min-w-0 flex-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-primary mb-0.5">
              <Smartphone className="w-3.5 h-3.5" />
              App no celular
            </div>
            <h3 className="font-heading font-bold text-base text-white leading-snug">
              Instale o Desenrola AI
            </h3>
            <p className="text-xs text-sidebar-foreground/80 mt-0.5 leading-relaxed">
              Acesse suas faturas direto da tela inicial, mais rápido e em tela cheia como um aplicativo.
            </p>
          </div>
        </div>

        {canNativePrompt ? (
          <div className="mt-4 flex items-center gap-2">
            <Button
              type="button"
              onClick={handleInstallClick}
              disabled={installing}
              className="flex-1 gradient-primary text-primary-foreground font-semibold shadow-md hover:opacity-95"
            >
              <Download className="w-4 h-4 mr-2" />
              {installing ? "Instalando..." : "Instalar agora"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={dismissPrompt}
              className="text-sidebar-foreground/80 hover:text-white hover:bg-sidebar-accent"
            >
              Agora não
            </Button>
          </div>
        ) : isIos ? (
          <div className="mt-3.5 space-y-2.5">
            <div className="rounded-xl bg-sidebar-accent/80 border border-sidebar-border p-3 space-y-2 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-sidebar-primary/20 text-sidebar-primary flex items-center justify-center shrink-0">
                  <Share className="w-3.5 h-3.5" />
                </span>
                <span>
                  <strong>1.</strong> Toque em <strong>Compartilhar</strong> na barra do navegador
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-sidebar-primary/20 text-sidebar-primary flex items-center justify-center shrink-0">
                  <PlusSquare className="w-3.5 h-3.5" />
                </span>
                <span>
                  <strong>2.</strong> Escolha <strong>&ldquo;Adicionar à Tela de Início&rdquo;</strong>
                </span>
              </div>
            </div>

            <Button
              type="button"
              variant="ghost"
              onClick={dismissPrompt}
              className="w-full text-xs text-sidebar-foreground/80 hover:text-white hover:bg-sidebar-accent h-9"
            >
              Entendi, fazer depois
            </Button>
          </div>
        ) : (
          <div className="mt-3.5 space-y-2.5">
            <div className="rounded-xl bg-sidebar-accent/80 border border-sidebar-border p-3 space-y-2 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-sidebar-primary/20 text-sidebar-primary flex items-center justify-center shrink-0">
                  <MoreVertical className="w-3.5 h-3.5" />
                </span>
                <span>
                  <strong>1.</strong> Toque no menu <strong>⋮</strong> do navegador
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-lg bg-sidebar-primary/20 text-sidebar-primary flex items-center justify-center shrink-0">
                  <Download className="w-3.5 h-3.5" />
                </span>
                <span>
                  <strong>2.</strong> Selecione <strong>&ldquo;Instalar aplicativo&rdquo;</strong> ou <strong>&ldquo;Adicionar à tela inicial&rdquo;</strong>
                </span>
              </div>
            </div>

            <Button
              type="button"
              variant="ghost"
              onClick={dismissPrompt}
              className="w-full text-xs text-sidebar-foreground/80 hover:text-white hover:bg-sidebar-accent h-9"
            >
              Agora não
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
