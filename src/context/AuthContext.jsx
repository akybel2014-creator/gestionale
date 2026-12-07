import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, clearStoredTokens, formatApiError, setStoredTokens } from "@/lib/api";
import { evaluateTrialState, normalizeSubscriptionStatus, saveLocalTrialRecord } from "@/stitch/trialService";
import {
    markPostRegistrationInstallEligible,
    saveLocalProfilo,
    setLocalAuthSession,
} from "@/services/gestionaleAccessAndSync";

const AuthCtx = createContext(null);

export const useAuth = () => useContext(AuthCtx);

function normalizeAziendaRow(row) {
    if (!row) return null;
    return {
        ...row,
        logo: row.logo_url || row.logo || null,
        foto: Array.isArray(row.foto) ? row.foto : [],
        categorie: Array.isArray(row.categorie) ? row.categorie : [],
        zone: Array.isArray(row.zone) ? row.zone : [],
        verified: row.verificata !== undefined ? Boolean(row.verificata) : Boolean(row.verified),
        plan: row.piano || row.plan || "free",
        subscription_status: normalizeSubscriptionStatus(row.subscription_status || (row.piano === "pro" ? "active" : "trial")),
        created_at: row.created_at || null,
        recensioni: Number(row.recensioni_count ?? row.recensioni ?? 0),
        rating: Number(row.rating) || 0,
    };
}

function translateAuthError(err) {
    const msg = String(err?.message || err || "");
    const lower = msg.toLowerCase();
    if (lower.includes("credenziali non valide") || lower.includes("invalid login credentials")) {
        return "Email o password non validi.";
    }
    if (lower.includes("email gia registrata") || lower.includes("already registered") || lower.includes("user already exists")) {
        return "Questa email è già registrata. Prova ad accedere.";
    }
    if (lower.includes("almeno 8 caratteri") || lower.includes("password should be at least")) {
        return "La password deve contenere almeno 8 caratteri.";
    }
    if (lower.includes("rate limit") || lower.includes("too many requests")) {
        return "Troppi tentativi ravvicinati. Attendi qualche minuto e riprova.";
    }
    if (lower.includes("email non valido") || lower.includes("invalid format")) {
        return "Inserisci un indirizzo email valido.";
    }
    return msg || "Si è verificato un errore durante l'autenticazione.";
}

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [azienda, setAzienda] = useState(null);
    const [loading, setLoading] = useState(true);

    const applySessionData = useCallback((sessionData) => {
        const rawUser = sessionData?.user || null;
        if (!rawUser) {
            setUser(null);
            setAzienda(null);
            return { user: null, azienda: null };
        }

        const aziendaObj = normalizeAziendaRow(sessionData?.azienda || null);
        const createdAt = rawUser.created_at || new Date().toISOString();
        // L'abbonamento del gestionale è verificato separatamente su Neon (`profile` / `device_trials`),
        // mai ereditato automaticamente dal profilo del portale principale.
        const trialEval = evaluateTrialState({
            created_at: createdAt,
            subscription_status: "trial",
        });

        const userObj = {
            id: rawUser.id,
            email: rawUser.email,
            name: rawUser.name || (rawUser.email ? rawUser.email.split("@")[0] : "Utente"),
            role: rawUser.role || "privato",
            telefono: rawUser.telefono || "",
            avatar_url: rawUser.avatar_url || null,
            created_at: createdAt,
            subscription_status: trialEval.subscriptionStatus,
        };

        saveLocalTrialRecord({
            created_at: createdAt,
            subscription_status: trialEval.subscriptionStatus,
            email: userObj.email,
            name: userObj.name,
        });

        if (userObj.role === "azienda" || aziendaObj) {
            saveLocalProfilo({
                id: String(userObj.id),
                email: userObj.email,
                nomeCompleto: userObj.name,
                ragioneSociale: aziendaObj?.nome || userObj.name || null,
                partitaIva: aziendaObj?.piva || null,
                telefono: aziendaObj?.telefono || userObj.telefono || null,
                ruolo: "azienda",
                pianoStato: "trial",
            });
            setLocalAuthSession(true);
        }

        setUser(userObj);
        setAzienda(aziendaObj);
        return { user: userObj, azienda: aziendaObj };
    }, []);

    // Verifica sessione attiva tramite API locale (/api/auth/me)
    const refreshMe = useCallback(async () => {
        try {
            const { data } = await api.get("/auth/me");
            if (!data?.user) {
                setUser(null);
                setAzienda(null);
                return false;
            }
            applySessionData(data);
            return true;
        } catch {
            setUser(null);
            setAzienda(null);
            return false;
        } finally {
            setLoading(false);
        }
    }, [applySessionData]);

    useEffect(() => {
        refreshMe();
    }, [refreshMe]);

    const login = useCallback(async (email, password) => {
        const cleanEmail = String(email || "").trim().toLowerCase();
        try {
            const { data } = await api.post("/auth/login", {
                email: cleanEmail,
                password,
            });
            setStoredTokens(data?.access_token, data?.refresh_token);
            return applySessionData(data);
        } catch (err) {
            throw new Error(translateAuthError(formatApiError(err)));
        }
    }, [applySessionData]);

    const register = useCallback(async (payload) => {
        const cleanEmail = String(payload?.email || "").trim().toLowerCase();
        const cleanName = String(payload?.name || "").trim();
        const ruolo = payload?.ruolo === "azienda" ? "azienda" : "privato";
        const azIn = payload?.azienda || null;

        try {
            const { data } = await api.post("/auth/register", {
                name: cleanName,
                email: cleanEmail,
                password: payload?.password,
                ruolo,
                azienda: ruolo === "azienda" ? {
                    nome: (azIn?.nome || cleanName).trim(),
                    categorie: Array.isArray(azIn?.categorie) && azIn.categorie.length > 0 ? azIn.categorie : ["Altri Servizi"],
                    zone: Array.isArray(azIn?.zone) ? azIn.zone : [],
                    piva: azIn?.piva || "",
                    descrizione: azIn?.descrizione || "",
                } : undefined,
            });

            setStoredTokens(data?.access_token, data?.refresh_token);
            const result = applySessionData(data);
            markPostRegistrationInstallEligible();
            return { ...result, needsEmailConfirmation: false };
        } catch (err) {
            throw new Error(translateAuthError(formatApiError(err)));
        }
    }, [applySessionData]);

    const logout = useCallback(async () => {
        try {
            await api.post("/auth/logout");
        } catch {
            /* ignora errori di rete in logout */
        } finally {
            clearStoredTokens();
            setLocalAuthSession(false);
            setUser(null);
            setAzienda(null);
        }
    }, []);

    const openGestionaleWithSso = useCallback(async (targetPath = "/") => {
        const cleanPath = String(targetPath || "/").startsWith("/")
            ? String(targetPath || "/")
            : `/${String(targetPath || "/")}`;
        const rawGestionaleUrl = String(import.meta.env.VITE_GESTIONALE_URL || "")
            .trim()
            .replace(/\/+$/, "");

        markPostRegistrationInstallEligible();

        let ssoHash = "";
        try {
            const { data } = await api.post("/auth/sso-token");
            if (data?.ssoToken) {
                ssoHash = `#sso=${encodeURIComponent(data.ssoToken)}`;
            }
        } catch {
            // Se il token SSO non è disponibile, prosegue comunque verso il gestionale
        }

        const baseUrl =
            rawGestionaleUrl && typeof window !== "undefined" && rawGestionaleUrl !== window.location.origin
                ? rawGestionaleUrl
                : "";
        window.location.assign(`${baseUrl}${cleanPath}${ssoHash}`);
    }, []);

    const trialStatus = useMemo(
        () => (user ? evaluateTrialState(user) : null),
        [user]
    );

    return (
        <AuthCtx.Provider
            value={{
                user,
                azienda,
                loading,
                trialStatus,
                login,
                register,
                logout,
                refreshMe,
                openGestionaleWithSso,
            }}
        >
            {children}
        </AuthCtx.Provider>
    );
}

export const dashboardPathFor = (role) =>
    role === "azienda" ? "/dashboard" : "/area-privato";
