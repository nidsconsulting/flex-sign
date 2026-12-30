import { useEffect, useState } from "react";
import { api } from "./api";

/**
 * Indique si l'inscription publique est ouverte.
 * `null` tant que la réponse n'est pas connue ; en cas d'échec, on considère
 * l'inscription fermée (le serveur reste l'autorité via SIGNUP_DISABLED).
 */
export function useSignupEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .authOptions()
      .then((res) => {
        if (!cancelled) setEnabled(res.signup_enabled === true);
      })
      .catch(() => {
        if (!cancelled) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return enabled;
}
