import { useState } from "react";
import { toast } from "sonner";
import { MapPin, Navigation, X, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Selettore posizione basato esclusivamente sulla geolocalizzazione nativa del browser.
 */
export default function LocationPicker({ value, onChange, testPrefix = "location" }) {
    const [busy, setBusy] = useState(false);

    // Rileva le coordinate attuali tramite API Geolocation del browser
    const locate = () => {
        if (!navigator.geolocation) {
            toast.error("Geolocalizzazione non disponibile su questo browser");
            return;
        }
        setBusy(true);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setBusy(false);
                onChange({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: "La mia posizione" });
            },
            () => {
                setBusy(false);
                toast.error("Posizione non disponibile: consenti la geolocalizzazione al browser");
            },
            { timeout: 8000 },
        );
    };

    return (
        <div className="relative w-full" data-testid={`${testPrefix}-picker`}>
            {value ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-brand/40 bg-brand/10 px-4 py-2.5">
                    <span className="flex items-center gap-2 text-sm font-medium text-brand truncate" data-testid={`${testPrefix}-active-label`}>
                        <MapPin className="h-4 w-4 shrink-0" /> {value.label}
                    </span>
                    <button
                        type="button"
                        data-testid={`${testPrefix}-reset-button`}
                        onClick={() => onChange(null)}
                        aria-label="Rimuovi posizione"
                        className="text-slate-400 hover:text-white transition-colors"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            ) : (
                <div className="flex flex-col sm:flex-row gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        data-testid={`${testPrefix}-geolocate-button`}
                        onClick={locate}
                        disabled={busy}
                        className="rounded-xl border-brand/50 text-brand hover:bg-brand hover:text-white hover:border-brand shrink-0"
                    >
                        {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Navigation className="h-4 w-4 mr-2" />}
                        Usa la mia posizione
                    </Button>
                </div>
            )}
        </div>
    );
}

