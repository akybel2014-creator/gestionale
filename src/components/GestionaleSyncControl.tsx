import React, { useEffect, useRef, useState } from "react";
import {
  exportLocalBackupJson,
  getSyncStatusMeta,
  importLocalBackupJson,
  pullFromCloud,
  SYNC_STATUS_EVENT,
  syncToCloud,
  type SyncStatusMeta,
} from "@/services/gestionaleSync";

export interface GestionaleSyncControlProps {
  /** ID utente autenticato da associare ai record su Neon */
  userId: string;
  /** UUID del profilo in tabella `profili` (opzionale) */
  profiloId?: string | null;
  /** Callback opzionale eseguita dopo un pull o ripristino JSON per ricaricare lo stato UI */
  onDataUpdated?: () => void;
  className?: string;
}

function formatItalianTimestamp(iso: string | null): string {
  if (!iso) return "Mai";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Mai";
  return d.toLocaleString("it-IT", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Componente pronto all'uso per sincronizzazione manuale su Neon e backup/ripristino .json.
 * Non esegue alcuna chiamata di rete automatica al mount.
 */
export default function GestionaleSyncControl({
  userId,
  profiloId = null,
  onDataUpdated,
  className = "",
}: GestionaleSyncControlProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [meta, setMeta] = useState<SyncStatusMeta>(() => getSyncStatusMeta());
  const [busyAction, setBusyAction] = useState<"push" | "pull" | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  // Ascolta solo gli eventi locali di aggiornamento stato (zero fetch automatici)
  useEffect(() => {
    const refreshMeta = () => setMeta(getSyncStatusMeta());
    window.addEventListener(SYNC_STATUS_EVENT, refreshMeta);
    window.addEventListener("storage", refreshMeta);
    return () => {
      window.removeEventListener(SYNC_STATUS_EVENT, refreshMeta);
      window.removeEventListener("storage", refreshMeta);
    };
  }, []);

  const handleSyncToCloud = async () => {
    if (busyAction) return;
    setLocalNotice(null);
    setBusyAction("push");
    try {
      const result = await syncToCloud({ userId, profiloId });
      setMeta(result.meta);
      if (result.skipped) {
        setLocalNotice(result.message);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handlePullFromCloud = async () => {
    if (busyAction) return;
    setLocalNotice(null);
    setBusyAction("pull");
    try {
      const result = await pullFromCloud({ userId, profiloId });
      setMeta(result.meta);
      if (result.ok) {
        onDataUpdated?.();
      } else if (result.skipped) {
        setLocalNotice(result.message);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportJson = () => {
    const filename = exportLocalBackupJson();
    setLocalNotice(`Backup scaricato: ${filename}`);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const res = importLocalBackupJson(text);
      setLocalNotice(res.message);
      setMeta(getSyncStatusMeta());
      if (res.ok) {
        onDataUpdated?.();
      }
    } catch {
      setLocalNotice("Impossibile leggere il file JSON selezionato.");
    }
  };

  const outcomeBadge = (() => {
    switch (meta.lastCloudOutcome) {
      case "success":
        return {
          label: "Sincronizzato",
          classes: "bg-status-success/15 text-status-success",
        };
      case "error":
        return {
          label: "Errore sync",
          classes: "bg-error-container text-on-error-container",
        };
      case "offline":
        return {
          label: "Offline (Locale)",
          classes: "bg-surface-container text-status-warning",
        };
      default:
        return {
          label: "Solo Locale",
          classes: "bg-surface-container text-on-surface-variant",
        };
    }
  })();

  return (
    <section
      aria-label="Stato sincronizzazione e backup"
      className={`w-full bg-surface-card rounded-2xl p-4 border border-border-slate shadow-sm flex flex-col gap-3 ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-headline-sm text-headline-sm text-on-surface font-bold">
              Sincronizzazione Cloud
            </h3>
            <span
              className={`px-2.5 py-0.5 rounded-full font-label-sm text-[11px] font-bold ${outcomeBadge.classes}`}
            >
              {outcomeBadge.label}
            </span>
          </div>
          <p className="font-body-sm text-body-sm text-text-muted mt-1">
            Ultimo salvataggio locale:{" "}
            <strong className="text-on-surface font-semibold">
              {formatItalianTimestamp(meta.lastLocalSaveAt)}
            </strong>{" "}
            · Ultimo aggiornamento cloud:{" "}
            <strong className="text-on-surface font-semibold">
              {formatItalianTimestamp(meta.lastCloudSyncAt)}
            </strong>
          </p>
        </div>
      </div>

      <p
        role="status"
        className="font-body-sm text-body-sm text-on-surface-variant bg-surface-container-low rounded-xl px-3 py-2"
      >
        {localNotice || meta.lastCloudMessage}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleSyncToCloud}
          disabled={busyAction !== null}
          aria-busy={busyAction === "push"}
          className="min-h-[42px] px-4 rounded-xl bg-primary-container hover:opacity-95 disabled:opacity-60 text-on-primary font-label-md text-label-md font-bold flex items-center gap-1.5 transition-all cursor-pointer"
        >
          <span className="material-symbols-outlined text-lg text-secondary-container">cloud_upload</span>
          <span>{busyAction === "push" ? "Sincronizzazione..." : "Sincronizza Ora"}</span>
        </button>

        <button
          type="button"
          onClick={handlePullFromCloud}
          disabled={busyAction !== null}
          aria-busy={busyAction === "pull"}
          className="min-h-[42px] px-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container disabled:opacity-60 border border-border-slate text-on-surface font-label-md text-label-md font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined text-lg text-secondary-container">cloud_download</span>
          <span>{busyAction === "pull" ? "Caricamento..." : "Carica dal Cloud"}</span>
        </button>
      </div>

      <div className="pt-2 border-t border-border-slate/80 flex flex-wrap items-center justify-between gap-2">
        <span className="font-label-sm text-label-sm font-bold text-on-surface">
          Backup Locale Dati
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            disabled={busyAction !== null}
            className="min-h-[40px] px-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-sm text-label-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-base text-secondary-container">download</span>
            <span>Scarica File di Backup (.json)</span>
          </button>

        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          onChange={handleImportJson}
          className="hidden"
        />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busyAction !== null}
            className="min-h-[40px] px-3 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface-variant font-label-sm text-label-sm font-semibold flex items-center gap-1 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">upload_file</span>
            <span>Importa .json</span>
          </button>
        </div>
      </div>
    </section>
  );
}
