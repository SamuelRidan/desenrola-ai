import { ReactNode, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  CreditCard, LayoutDashboard, Upload, FileText, Users,
  Receipt, Tag, LogOut, Menu, X, ChevronRight, Wallet, BarChart3, Target, Camera, Download, BellRing
} from "lucide-react";
import { Button } from "@/components/ui/button";
import logoImg from "@/img/logo desenrola AI.png";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import UserPhotosDialog from "@/components/UserPhotosDialog";
import NotificationBell from "@/components/NotificationBell";
import { usePwaInstall } from "@/hooks/usePwaInstall";

interface NavItem {
  label: string;
  href: string;
  icon: ReactNode;
  roles?: ("admin" | "user")[];
}

const navItems: NavItem[] = [
  { label: "Transações", href: "/transacoes", icon: <FileText className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Painel", href: "/painel", icon: <LayoutDashboard className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Cockpit", href: "/cockpit", icon: <BarChart3 className="w-5 h-5" />, roles: ["admin"] },
  { label: "Cartões", href: "/cartoes", icon: <CreditCard className="w-5 h-5" />, roles: ["admin"] },
  { label: "Importar Fatura", href: "/importar", icon: <Upload className="w-5 h-5" />, roles: ["admin"] },
  { label: "Despesas Mensais", href: "/despesas", icon: <Receipt className="w-5 h-5" />, roles: ["user"] },
  { label: "Divisão de Despesas", href: "/divisao", icon: <Users className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Pagamentos", href: "/pagamentos", icon: <Wallet className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Plano de Quitação", href: "/quitacao", icon: <Target className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Apelidos", href: "/apelidos", icon: <Tag className="w-5 h-5" />, roles: ["admin", "user"] },
  { label: "Notificações Push", href: "/notificacoes", icon: <BellRing className="w-5 h-5" />, roles: ["admin"] },
  { label: "Usuários", href: "/usuarios", icon: <Users className="w-5 h-5" />, roles: ["admin"] },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const { profile, role, signOut } = useAuth();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [photoDialogOpen, setPhotoDialogOpen] = useState(false);
  const {
    isIos,
    isInstalled,
    canShowInstallAction,
    canNativePrompt,
    triggerInstall,
    openInstallPrompt,
  } = usePwaInstall();

  const isIosStandalone = isIos && isInstalled;

  const handleManualInstall = () => {
    setSidebarOpen(false);
    if (canNativePrompt) {
      void triggerInstall();
    } else {
      openInstallPrompt();
    }
  };

  const filteredItems = navItems.filter(
    (item) => !item.roles || (role && item.roles.includes(role))
  );

  const SidebarContent = ({ isMobileDrawer = false }: { isMobileDrawer?: boolean }) => (
    <div className="flex flex-col h-full">
      <div className="relative h-[96px] lg:h-[120px] flex items-center justify-center shrink-0 px-4">
        <img
          src={logoImg}
          alt="Desenrola AI"
          className={cn(
            "h-auto object-contain",
            isMobileDrawer ? "w-[210px] mr-8" : "w-[300px] max-w-none"
          )}
        />
        {isMobileDrawer && (
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Fechar menu"
            className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-xl flex items-center justify-center text-sidebar-foreground hover:bg-sidebar-accent active:scale-95 transition-all touch-manipulation"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-1 space-y-1">
        {filteredItems.map((item) => {
          const active = location.pathname === item.href;
          return (
            <Link
              key={item.href}
              to={item.href}
              onClick={() => setSidebarOpen(false)}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all",
                active
                  ? "bg-sidebar-accent text-sidebar-primary"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/60"
              )}
            >
              {item.icon}
              {item.label}
              {active && <ChevronRight className="w-4 h-4 ml-auto" />}
            </Link>
          );
        })}
      </nav>

      <div
        className={cn(
          "p-4 border-t border-sidebar-border shrink-0",
          isMobileDrawer && "mobile-drawer-safe-bottom"
        )}
      >
        <button
          type="button"
          onClick={() => {
            setSidebarOpen(false);
            setPhotoDialogOpen(true);
          }}
          title="Trocar foto de perfil"
          className="w-full flex items-center gap-3 mb-3 px-2 py-1.5 rounded-lg hover:bg-sidebar-accent/60 transition-colors text-left group"
        >
          <div className="relative shrink-0">
            {profile?.avatar_url ? (
              <Avatar className="w-9 h-9 border border-sidebar-border shadow-sm">
                <AvatarImage src={profile.avatar_url} className="object-cover" />
                <AvatarFallback>{profile?.full_name?.[0]?.toUpperCase() || "U"}</AvatarFallback>
              </Avatar>
            ) : (
              <div className="w-9 h-9 rounded-full gradient-primary flex items-center justify-center text-xs font-bold text-primary-foreground shadow-sm">
                {profile?.full_name?.[0]?.toUpperCase() || "U"}
              </div>
            )}
            <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-sidebar-accent border border-sidebar-border flex items-center justify-center text-sidebar-foreground">
              <Camera className="w-2.5 h-2.5" />
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-sidebar-foreground truncate">
              {profile?.full_name || "Usuário"}
            </p>
            <p className="text-[11px] text-sidebar-muted">
              {role === "admin" ? "Admin · Gerenciar fotos" : "Trocar minha foto"}
            </p>
          </div>
        </button>
        <NotificationBell variant="sidebar" />
        {canShowInstallAction && (
          <Button
            type="button"
            variant="ghost"
            className="w-full justify-start mb-1 text-sidebar-primary hover:text-sidebar-primary hover:bg-sidebar-accent font-medium"
            onClick={handleManualInstall}
          >
            <Download className="w-4 h-4 mr-2" />
            Instalar no celular
          </Button>
        )}
        <Button
          variant="ghost"
          className="w-full justify-start text-sidebar-foreground hover:bg-sidebar-accent"
          onClick={signOut}
        >
          <LogOut className="w-4 h-4 mr-2" />
          Sair
        </Button>
      </div>
    </div>
  );

  return (
    <div className="min-h-[100dvh] flex bg-background">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 flex-col bg-sidebar border-r border-sidebar-border fixed inset-y-0 left-0 z-30">
        <SidebarContent />
      </aside>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-50">
          <div
            className="absolute inset-0 bg-foreground/50 backdrop-blur-[1px]"
            onClick={() => setSidebarOpen(false)}
          />
          <aside
            className={cn(
              "absolute left-0 top-0 bottom-0 w-72 max-w-[85vw] bg-sidebar shadow-elevated mobile-drawer-safe-top",
              isIosStandalone && "ios-standalone"
            )}
          >
            <SidebarContent isMobileDrawer />
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 lg:ml-64 min-h-[100dvh]">
        {/* Mobile Header (Safe-area aware for iOS Dynamic Island / Notch / Status Bar) */}
        <header
          className={cn(
            "lg:hidden sticky top-0 z-30 flex-none flex items-center justify-between border-b border-sidebar-border bg-sidebar text-sidebar-foreground shadow-sm mobile-header-safe",
            isIos && "ios-device",
            isIosStandalone && "ios-standalone"
          )}
        >
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Abrir menu"
            className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-sidebar-accent text-white border border-sidebar-border active:scale-95 transition-transform touch-manipulation"
          >
            <Menu className="w-6 h-6" />
          </button>

          <span className="font-heading font-bold text-base text-white tracking-tight">
            Desenrola AI
          </span>

          <div className="flex items-center gap-1.5">
            {canShowInstallAction && (
              <button
                type="button"
                onClick={handleManualInstall}
                title="Instalar aplicativo no celular"
                aria-label="Instalar aplicativo no celular"
                className="inline-flex items-center gap-1 h-10 px-2.5 rounded-xl text-xs font-semibold bg-sidebar-primary/20 text-sidebar-primary border border-sidebar-primary/30 active:scale-95 transition-all touch-manipulation"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden xs:inline">Instalar</span>
              </button>
            )}
            <NotificationBell variant="header" />
          </div>
        </header>

        <main className="flex-1 p-4 md:p-6 lg:p-8 animate-fade-in w-full max-w-[100vw] overflow-x-hidden">
          {children}
        </main>
      </div>

      <UserPhotosDialog
        open={photoDialogOpen}
        onOpenChange={setPhotoDialogOpen}
        onlySelf={role !== "admin"}
      />
    </div>
  );
}
