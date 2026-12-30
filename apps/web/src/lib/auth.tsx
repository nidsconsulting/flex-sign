import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "./api";
import { mfaStatusOf, type MfaStatus } from "./mfa";

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
}

export interface AuthOrganization {
  id: string;
  name: string;
}

interface AuthState {
  user: AuthUser | null;
  organizations: AuthOrganization[];
  currentOrgId: string | null;
  loading: boolean;
  /** État MFA de la session courante (routage : challenge / enrôlement / accès normal). */
  mfaStatus: MfaStatus;
  /** Retourne l'état MFA de la nouvelle session pour choisir la page suivante. */
  login: (email: string, password: string) => Promise<MfaStatus>;
  register: (payload: {
    email: string;
    password: string;
    organization_name: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  /** Second facteur après connexion (`POST /auth/mfa/challenge`). */
  challengeMfa: (code: string) => Promise<void>;
  /** Démarre l'enrôlement : secret + URI `otpauth` à afficher en QR code. */
  setupMfa: () => Promise<{ secret: string; otpauth: string }>;
  /** Confirme l'enrôlement (`POST /auth/mfa/verify`). */
  verifyMfa: (code: string) => Promise<void>;
  setCurrentOrgId: (id: string) => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

function asUser(data: unknown): AuthUser | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const user = (obj.user as Record<string, unknown> | undefined) ?? obj;
  const id = user.id ?? user.userId ?? obj.user_id;
  const email = user.email ?? obj.email;
  if (typeof id !== "string" || typeof email !== "string") return null;
  return {
    id,
    email,
    name: typeof user.name === "string" ? user.name : undefined,
  };
}

function asOrgs(data: unknown): AuthOrganization[] {
  if (data && typeof data === "object" && Array.isArray((data as { organizations?: unknown }).organizations)) {
    return asOrgs((data as { organizations: unknown[] }).organizations);
  }

  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
      ? ((data as { data: unknown[] }).data)
      : [];

  return list
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const o = item as Record<string, unknown>;
      const nested =
        o.organization && typeof o.organization === "object"
          ? (o.organization as Record<string, unknown>)
          : o;
      if (typeof nested.id !== "string") return null;
      return {
        id: nested.id,
        name: typeof nested.name === "string" ? nested.name : nested.id,
      };
    })
    .filter((x): x is AuthOrganization => Boolean(x));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [organizations, setOrganizations] = useState<AuthOrganization[]>([]);
  const [currentOrgId, setCurrentOrgId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [mfaStatus, setMfaStatus] = useState<MfaStatus>("ok");

  const load = useCallback(async (): Promise<MfaStatus> => {
    try {
      const me = await api.me();
      const nextUser = asUser(me);
      const orgs = asOrgs(me);
      if (!nextUser) throw new Error("no user");
      const status = mfaStatusOf(me);
      setUser(nextUser);
      setOrganizations(orgs);
      setCurrentOrgId((prev) => prev ?? orgs[0]?.id ?? null);
      setMfaStatus(status);
      return status;
    } catch {
      setMfaStatus("ok");
      try {
        const memberships = await api.listOrganizations();
        const orgs = asOrgs(memberships);
        setOrganizations(orgs);
        setCurrentOrgId((prev) => prev ?? orgs[0]?.id ?? null);
        if (orgs.length === 0) {
          setUser(null);
        }
      } catch {
        setUser(null);
        setOrganizations([]);
        setCurrentOrgId(null);
      }
    } finally {
      setLoading(false);
    }
    return "ok";
  }, []);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    const nextUser = asUser(res);
    setUser(nextUser ?? { id: "session", email });
    const status = await load();
    const required =
      res && typeof res === "object" && (res as { mfa_required?: unknown }).mfa_required === true;
    return required ? "challenge" : status;
  }, [load]);

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      organization_name: string;
    }) => {
      const res = await api.register(payload);
      const nextUser = asUser(res);
      setUser(nextUser ?? { id: "session", email: payload.email });
      await refresh();
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      setOrganizations([]);
      setCurrentOrgId(null);
      setMfaStatus("ok");
    }
  }, []);

  const challengeMfa = useCallback(async (code: string) => {
    await api.mfaChallenge({ token: code });
    await load();
  }, [load]);

  const setupMfa = useCallback(() => api.mfaSetup(), []);

  const verifyMfa = useCallback(async (code: string) => {
    await api.mfaVerify({ token: code });
    await load();
  }, [load]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      organizations,
      currentOrgId,
      loading,
      mfaStatus,
      login,
      register,
      logout,
      challengeMfa,
      setupMfa,
      verifyMfa,
      setCurrentOrgId,
      refresh,
    }),
    [
      user,
      organizations,
      currentOrgId,
      loading,
      mfaStatus,
      login,
      register,
      logout,
      challengeMfa,
      setupMfa,
      verifyMfa,
      refresh,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
