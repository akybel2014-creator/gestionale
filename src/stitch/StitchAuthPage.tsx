import React, { useState } from "react";
import {
  Building2,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  EyeOff,
  FileText,
  Lock,
  Mail,
  MessageCircle,
  Percent,
  Phone,
  Play,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import Logo from "@/components/Logo";
import {
  enterPreviewTestProfile,
  exportLocalBackupPdf,
  getLocalPreventivi,
  getLocalProfilo,
  registerOrAccessLocalFirstOnDemand,
} from "@/services/gestionaleAccessAndSync";
import { formatItalianWhatsAppPhone } from "./pocketStore";

type AuthMode = "register" | "login";

export interface StitchAuthPageProps {
  /** Callback opzionale invocata al completamento di registrazione o accesso */
  onAuthenticated?: () => void;
}

/**
 * Punti chiave mostrati nella colonna brand su desktop (>= 1024px)
 * per bilanciare lo spazio ampio da scrivania mantenendo identica l'identità visiva.
 */
const GESTIONALE_HIGHLIGHTS = [
  {
    icon: Percent,
    title: "IVA e Bonus edilizi automatici",
    description: "Aliquote 22%, 10%, 4%, Forfettario, Reverse Charge e detrazioni 50% / 65% / 75% / 36%.",
  },
  {
    icon: FileText,
    title: "PDF professionale pronto in cantiere",
    description: "Genera preventivi chiari con riepilogo imponibile, IVA e risparmio fiscale.",
  },
  {
    icon: MessageCircle,
    title: "Invio diretto su WhatsApp",
    description: "Apri la chat del cliente con il messaggio riepilogativo e il PDF appena creato.",
  },
  {
    icon: Cloud,
    title: "Local-First, Backup PDF e Cloud Neon",
    description: "Funziona anche offline: esportazione PDF sempre disponibile e sync cloud su richiesta.",
  },
];

export default function StitchAuthPage({ onAuthenticated }: StitchAuthPageProps) {
  const savedProfilo = getLocalProfilo();
  const [mode, setMode] = useState<AuthMode>("register");
  const [companyName, setCompanyName] = useState(
    () => savedProfilo?.ragioneSociale || savedProfilo?.nomeCompleto || ""
  );
  const [phoneInput, setPhoneInput] = useState(
    () => (savedProfilo?.telefono || "").replace(/^\+39\s*/, "")
  );
  const [email, setEmail] = useState(() => savedProfilo?.email || "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const localQuotesCount = getLocalPreventivi().length;

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  // Accesso immediato in 1 clic con profilo locale/di prova (nessuna chiamata automatica in loop)
  const handleQuickPreviewEntry = () => {
    if (submitting) return;
    setErrorMsg(null);
    enterPreviewTestProfile();
    onAuthenticated?.();
  };

  // Registrazione esplicita su click: salva in locale (Local-First) e sincronizza su Neon senza Supabase
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanName = companyName.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName) {
      setErrorMsg("Inserisci il tuo nome o il nome della tua ditta.");
      return;
    }

    const { isValid, formattedPhone } = formatItalianWhatsAppPhone(phoneInput);
    if (!isValid) {
      setErrorMsg("Inserisci un numero di cellulare WhatsApp italiano valido (es. 348 1234567).");
      return;
    }

    if (!cleanEmail || !cleanEmail.includes("@")) {
      setErrorMsg("Inserisci un indirizzo email valido.");
      return;
    }

    if (password.length < 6) {
      setErrorMsg("La password deve avere almeno 6 caratteri.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await registerOrAccessLocalFirstOnDemand({
        mode: "register",
        email: cleanEmail,
        companyName: cleanName,
        formattedPhone,
      });
      setInfoMsg(result.message);
      onAuthenticated?.();
    } catch {
      setErrorMsg("Impossibile completare la registrazione. Riprova.");
    } finally {
      setSubmitting(false);
    }
  };

  // Accesso esplicito su click: ripristina accesso Local-First e verifica stato su /api/gestionale
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setErrorMsg("Inserisci la tua email.");
      return;
    }
    if (!password) {
      setErrorMsg("Inserisci la tua password.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await registerOrAccessLocalFirstOnDemand({
        mode: "login",
        email: cleanEmail,
      });
      setInfoMsg(result.message);
      onAuthenticated?.();
    } catch {
      setErrorMsg("Impossibile completare l'accesso. Riprova.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportLocalBackup = () => {
    const filename = exportLocalBackupPdf();
    setBackupNotice(`Backup PDF scaricato: ${filename}`);
  };

  return (
    <div className="stitch-app min-h-screen w-full overflow-x-clip bg-surface text-on-surface flex flex-col">
      {/* Contenitore principale: colonna singola su smartphone (< 1024px), griglia bilanciata a due colonne su PC (>= 1024px) */}
      <div className="w-full flex-1 flex flex-col lg:max-w-6xl lg:mx-auto lg:px-8 lg:py-10 lg:justify-center">
        <div className="w-full flex flex-col lg:grid lg:grid-cols-12 lg:gap-8 lg:items-stretch">
          {/* Colonna sinistra: Header Brand scuro (mobile compatto in alto, desktop card/colonna sinistra) */}
          <header className="w-full lg:col-span-5 bg-primary-container text-on-primary pt-10 sm:pt-12 pb-12 px-4 rounded-b-[2rem] shadow-md shrink-0 lg:rounded-3xl lg:p-8 lg:shadow-lg lg:flex lg:flex-col lg:justify-between">
            <div className="w-full max-w-md mx-auto lg:max-w-none flex flex-col items-center lg:items-start text-center lg:text-left gap-3 lg:gap-4">
              <Logo size={36} />
              <h1 className="font-headline-md text-headline-md sm:text-[24px] lg:text-[28px] font-bold text-on-primary leading-snug lg:leading-tight">
                Il Gestionale Preventivi per Artigiani e Imprese
              </h1>
              <p className="font-body-sm text-body-sm lg:text-body-md text-on-primary-container max-w-xs lg:max-w-none leading-relaxed">
                Preventivi rapidi dal cantiere con calcolo IVA, Bonus edilizi, PDF e invio diretto su WhatsApp.
              </p>

              {/* Riepilogo funzionale visibile su desktop (>= 1024px) */}
              <ul className="hidden lg:flex lg:flex-col lg:gap-3.5 lg:mt-4 lg:pt-5 lg:border-t lg:border-white/10 lg:w-full">
                {GESTIONALE_HIGHLIGHTS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.title} className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl bg-white/10 text-secondary-container flex items-center justify-center shrink-0 mt-0.5">
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-label-md text-label-md font-bold text-on-primary leading-snug">
                          {item.title}
                        </p>
                        <p className="font-body-sm text-[13px] text-on-primary-container leading-snug mt-0.5">
                          {item.description}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="hidden lg:flex lg:items-center lg:gap-2 lg:mt-6 lg:pt-4 lg:border-t lg:border-white/10 text-xs text-on-primary-container">
              <CheckCircle2 className="w-4 h-4 text-secondary-container shrink-0" aria-hidden="true" />
              <span>Ottimizzato per smartphone in cantiere e scrivania su Windows, macOS e Linux</span>
            </div>
          </header>

          {/* Colonna destra: Card bianca arrotondata Registrati Gratis / Accedi */}
          <main className="flex-1 w-full max-w-md mx-auto px-4 -mt-5 pb-10 flex flex-col items-center lg:col-span-7 lg:max-w-none lg:px-0 lg:mt-0 lg:pb-0 lg:justify-center">
            <section className="w-full bg-surface-card rounded-3xl p-5 sm:p-6 lg:p-8 shadow-lg border border-border-slate flex flex-col gap-5">
              {/* Switch Tab Registrati Gratis / Accedi */}
              <div
                role="tablist"
                aria-label="Modalità accesso"
                className="grid grid-cols-2 gap-1.5 p-1.5 rounded-2xl bg-surface-container-low border border-border-slate/70"
              >
                <button
                  type="button"
                  role="tab"
                  id="auth-tab-register"
                  aria-selected={mode === "register"}
                  onClick={() => switchMode("register")}
                  className={`min-h-[44px] rounded-xl font-label-md text-label-md font-bold transition-all cursor-pointer whitespace-nowrap ${
                    mode === "register"
                      ? "bg-primary-container text-on-primary shadow-sm"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  Registrati Gratis
                </button>
                <button
                  type="button"
                  role="tab"
                  id="auth-tab-login"
                  aria-selected={mode === "login"}
                  onClick={() => switchMode("login")}
                  className={`min-h-[44px] rounded-xl font-label-md text-label-md font-bold transition-all cursor-pointer whitespace-nowrap ${
                    mode === "login"
                      ? "bg-primary-container text-on-primary shadow-sm"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  Accedi
                </button>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl bg-error-container text-on-error-container px-3.5 py-2.5 font-body-sm text-body-sm font-medium flex items-center gap-2"
                >
                  <span className="material-symbols-outlined text-lg shrink-0">error</span>
                  <span>{errorMsg}</span>
                </div>
              )}

              {infoMsg && (
                <div
                  role="status"
                  className="rounded-xl bg-status-success/12 border border-status-success/30 text-status-success px-3.5 py-2.5 font-body-sm text-body-sm font-medium flex items-center gap-2"
                >
                  <span className="material-symbols-outlined text-lg shrink-0">check_circle</span>
                  <span>{infoMsg}</span>
                </div>
              )}

              {mode === "register" ? (
                <form
                  onSubmit={handleRegister}
                  className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 lg:gap-4"
                  noValidate
                >
                  {/* Nome o Nome Ditta */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="reg-company-name"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Nome o Nome Ditta *
                    </label>
                    <div className="relative flex items-center">
                      <Building2 className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                      <input
                        id="reg-company-name"
                        type="text"
                        required
                        autoComplete="organization"
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                        placeholder="Es. Mario Rossi Termoidraulica"
                        className="w-full h-12 pl-10 pr-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container"
                      />
                    </div>
                  </div>

                  {/* Cellulare WhatsApp +39 fisso */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="reg-whatsapp-phone"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Numero di Cellulare WhatsApp *
                    </label>
                    <div className="flex items-stretch rounded-xl bg-surface-container-low border border-border-slate focus-within:ring-2 focus-within:ring-secondary-container/40 focus-within:border-secondary-container overflow-hidden">
                      <span className="px-3.5 flex items-center gap-1.5 bg-surface-container text-on-surface font-label-md text-label-md font-bold border-r border-border-slate shrink-0 select-none">
                        <Phone className="w-3.5 h-3.5 text-[#16A34A]" />
                        <span>+39</span>
                      </span>
                      <input
                        id="reg-whatsapp-phone"
                        type="tel"
                        inputMode="tel"
                        required
                        autoComplete="tel-national"
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        placeholder="348 1234567"
                        className="w-full h-12 px-3.5 bg-transparent font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Email */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="reg-email"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Email *
                    </label>
                    <div className="relative flex items-center">
                      <Mail className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                      <input
                        id="reg-email"
                        type="email"
                        inputMode="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="nome@tuaazienda.it"
                        className="w-full h-12 pl-10 pr-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container"
                      />
                    </div>
                  </div>

                  {/* Password */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="reg-password"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Password (minimo 6 caratteri) *
                    </label>
                    <div className="relative flex items-center">
                      <Lock className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                      <input
                        id="reg-password"
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Almeno 6 caratteri"
                        className="w-full h-12 pl-10 pr-11 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container"
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? "Nascondi password" : "Mostra password"}
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-2 w-9 h-9 rounded-lg flex items-center justify-center text-text-muted hover:text-on-surface cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-2 pt-1">
                    <button
                      type="submit"
                      id="auth-register-submit-btn"
                      disabled={submitting}
                      className="w-full h-14 rounded-2xl bg-secondary-container hover:opacity-95 active:scale-[0.98] disabled:opacity-60 transition-all text-on-secondary font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
                    >
                      <UserCheck className="w-5 h-5 shrink-0" />
                      <span>{submitting ? "Creazione account..." : "Crea Account Gratuito"}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form
                  onSubmit={handleLogin}
                  className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 lg:gap-4"
                  noValidate
                >
                  {/* Email */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="login-email"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Email *
                    </label>
                    <div className="relative flex items-center">
                      <Mail className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                      <input
                        id="login-email"
                        type="email"
                        inputMode="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="nome@tuaazienda.it"
                        className="w-full h-12 pl-10 pr-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container"
                      />
                    </div>
                  </div>

                  {/* Password */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="login-password"
                      className="font-label-md text-label-md text-on-surface font-semibold"
                    >
                      Password *
                    </label>
                    <div className="relative flex items-center">
                      <Lock className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                      <input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="La tua password"
                        className="w-full h-12 pl-10 pr-11 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container"
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? "Nascondi password" : "Mostra password"}
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-2 w-9 h-9 rounded-lg flex items-center justify-center text-text-muted hover:text-on-surface cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-2 pt-1">
                    <button
                      type="submit"
                      id="auth-login-submit-btn"
                      disabled={submitting}
                      className="w-full h-14 rounded-2xl bg-[#16A34A] hover:bg-[#15803D] active:scale-[0.98] disabled:opacity-60 transition-all text-white font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
                    >
                      <span>{submitting ? "Accesso in corso..." : "Entra nel Gestionale"}</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Accesso rapido in 1 clic per anteprima/test senza blocchi */}
              <div className="pt-1 flex flex-col gap-1.5">
                <button
                  type="button"
                  id="auth-quick-preview-btn"
                  disabled={submitting}
                  onClick={handleQuickPreviewEntry}
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-surface-container-low hover:bg-surface-container border border-primary/25 text-primary font-label-md text-label-md font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Play className="w-4 h-4 text-secondary-container shrink-0" aria-hidden="true" />
                  <span>Entra con profilo di prova / anteprima</span>
                </button>
                <p className="text-center font-body-sm text-[11px] text-text-muted">
                  Apre subito dashboard, preventivi, interventi e simulatore stati senza registrazione
                </p>
              </div>

              {/* Sezione Local-First e Backup JSON sempre accessibile */}
              <div className="pt-3 border-t border-border-slate/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                <div className="flex items-center gap-2 text-on-surface-variant font-body-sm text-[12px]">
                  <ShieldCheck className="w-4 h-4 text-status-success shrink-0" aria-hidden="true" />
                  <span>
                    Dati salvati sul dispositivo
                    {localQuotesCount > 0 ? ` (${localQuotesCount} preventivi in locale)` : ""}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleExportLocalBackup}
                  className="min-h-[40px] px-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 text-secondary-container shrink-0" aria-hidden="true" />
                  <span>Esporta Backup</span>
                </button>
              </div>

              {backupNotice && (
                <p
                  role="status"
                  className="rounded-xl bg-status-success/12 border border-status-success/30 text-status-success px-3.5 py-2 font-body-sm text-body-sm font-medium"
                >
                  {backupNotice}
                </p>
              )}
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
