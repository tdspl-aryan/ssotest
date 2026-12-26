"use client";

import { useCallback, useEffect, useState } from "react";

type DataResponse = {
  returnCode: number;
  responseDateTime: string;
  description: string;
};

type WindowsUserModel = {
  fullUsername: string;
  username: string;
  domain: string | null;
  isAuthenticated: boolean;
  authenticationType: string | null;
  machineName: string;
  source: string;
};

type WindowsUserDTO = {
  dataResponse: DataResponse;
  data: WindowsUserModel | null;
};

type AuthenticationDTO = {
  dataResponse: DataResponse;
  authToken?: string | null;
  expiresAt?: string | null;
  data?: unknown;
};

type ViewState = "checking" | "authenticated" | "login";

const CONFIGURED_API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const CONFIGURED_GATEWAY_BASE = (process.env.NEXT_PUBLIC_GATEWAY_URL ?? "").replace(/\/+$/, "");
const API_PORT = process.env.NEXT_PUBLIC_API_PORT ?? "9002";
const GATEWAY_PORT = process.env.NEXT_PUBLIC_GATEWAY_PORT ?? "9003";

function getApiBase(): string {
  if (CONFIGURED_API_BASE) return CONFIGURED_API_BASE;
  if (typeof window !== "undefined") {
    return `${window.location.protocol}//${window.location.hostname}:${API_PORT}`;
  }
  return `http://localhost:${API_PORT}`;
}

function getGatewayBase(): string {
  if (CONFIGURED_GATEWAY_BASE) return CONFIGURED_GATEWAY_BASE;
  if (typeof window !== "undefined") {
    return `${window.location.protocol}//${window.location.hostname}:${GATEWAY_PORT}`;
  }
  return `http://localhost:${GATEWAY_PORT}`;
}

function getWindowsUserUrl(): string {
  return `${getApiBase()}/api/Auth/GetWindowsUser`;
}

function getSignInUrl(): string {
  return `${getGatewayBase()}/api/SignIn`;
}

function getInitials(value: string): string {
  const cleaned = value.trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/[._\-\s\\]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

async function callSignIn(
  userName: string,
  password: string,
  isDirectLogin: boolean,
  signal?: AbortSignal,
): Promise<AuthenticationDTO> {
  const signInUrl = getSignInUrl();
  const response = await fetch(signInUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    credentials: "include",
    cache: "no-store",
    signal,
    body: JSON.stringify({
      userName,
      password,
      loginMode: 1,
      orgId: 0,
      isDirectLogin,
    }),
  });

  if (!response.ok) {
    throw new Error(
      `SignIn returned HTTP ${response.status} from ${signInUrl}`,
    );
  }

  return (await response.json()) as AuthenticationDTO;
}

export function UserDetails() {
  const [view, setView] = useState<ViewState>("checking");
  const [windowsUser, setWindowsUser] = useState<WindowsUserModel | null>(null);
  const [authResult, setAuthResult] = useState<AuthenticationDTO | null>(null);
  const [loginMethod, setLoginMethod] = useState<"sso" | "password">("sso");

  const [userName, setUserName] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const attemptAutoLogin = useCallback(async (signal?: AbortSignal) => {
    let detectedUser: WindowsUserModel | null = null;

    // Step 1: Fetch Windows user from SsoBackend.APIServices (IIS Windows Auth)
    const windowsUserUrl = getWindowsUserUrl();
    try {
      const userRes = await fetch(windowsUserUrl, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        signal,
      });

      if (!userRes.ok) {
        throw new Error(
          `GetWindowsUser returned HTTP ${userRes.status} from ${windowsUserUrl}`,
        );
      }

      const dto = (await userRes.json()) as WindowsUserDTO;
      if (dto.dataResponse?.returnCode !== 0 || !dto.data?.username) {
        throw new Error(
          dto.dataResponse?.description || "Unable to detect Windows user.",
        );
      }

      detectedUser = dto.data;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return { aborted: true as const };
      }
      return {
        aborted: false as const,
        matched: false as const,
        windowsUser: null,
        message:
          err instanceof Error
            ? err.message
            : "Could not detect Windows user automatically.",
      };
    }

    // Step 2: Send detected username to SsoBackend.APIGateway POST /api/SignIn
    try {
      const signInDto = await callSignIn(
        detectedUser.username,
        "",
        true,
        signal,
      );

      if (signInDto.dataResponse?.returnCode === 0 && signInDto.authToken) {
        return {
          aborted: false as const,
          matched: true as const,
          windowsUser: detectedUser,
          authResult: signInDto,
        };
      }

      return {
        aborted: false as const,
        matched: false as const,
        windowsUser: detectedUser,
        message:
          signInDto.dataResponse?.description ||
          `Auto-login did not match "${detectedUser.username}". Please sign in below.`,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return { aborted: true as const };
      }
      return {
        aborted: false as const,
        matched: false as const,
        windowsUser: detectedUser,
        message:
          err instanceof Error
            ? err.message
            : "SignIn API call failed. Please sign in below.",
      };
    }
  }, []);

  const applyOutcome = useCallback(
    (outcome: Awaited<ReturnType<typeof attemptAutoLogin>>) => {
      if (outcome.aborted) return;

      setWindowsUser(outcome.windowsUser);
      if (outcome.windowsUser?.username) {
        setUserName(outcome.windowsUser.username);
      }

      if (outcome.matched) {
        setAuthResult(outcome.authResult);
        setLoginMethod("sso");
        setNotice(null);
        setError(null);
        setView("authenticated");
      } else {
        setAuthResult(null);
        setNotice(outcome.message);
        setError(null);
        setView("login");
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();

    attemptAutoLogin(controller.signal).then(applyOutcome);

    return () => controller.abort();
  }, [attemptAutoLogin, applyOutcome]);

  const handleRetryAutoLogin = async () => {
    setView("checking");
    setError(null);
    setNotice(null);
    const outcome = await attemptAutoLogin();
    applyOutcome(outcome);
  };

  const handleManualSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (!userName.trim() || !password) {
      setError("Please enter both username and password.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const signInDto = await callSignIn(userName.trim(), password, false);
      if (signInDto.dataResponse?.returnCode === 0 && signInDto.authToken) {
        setAuthResult(signInDto);
        setLoginMethod("password");
        setNotice(null);
        setPassword("");
        setView("authenticated");
      } else {
        setError(signInDto.dataResponse?.description || "Invalid credentials.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to reach SignIn API.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = () => {
    setAuthResult(null);
    setPassword("");
    setError(null);
    setNotice("Signed out. Enter your credentials or retry auto-login.");
    setView("login");
  };

  if (view === "checking") {
    return (
      <div className="space-y-4 py-4 text-center">
        <div className="mx-auto h-9 w-9 animate-spin rounded-full border-3 border-indigo-200 border-t-indigo-600 dark:border-indigo-900 dark:border-t-indigo-400" />
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Checking Windows sign-in...
          </p>
          <p className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
            /api/Auth/GetWindowsUser (:{API_PORT}) → /api/SignIn (:{GATEWAY_PORT})
          </p>
        </div>
      </div>
    );
  }

  if (view === "authenticated" && authResult) {
    const displayUser = windowsUser?.username || userName || "User";
    const fullName =
      windowsUser?.fullUsername || userName || "Authenticated User";
    const tokenPreview = authResult.authToken
      ? `${authResult.authToken.slice(0, 28)}...`
      : "none";

    const rows: Array<[string, string]> = [
      [
        "loginMethod",
        loginMethod === "sso" ? "Windows Auto-Login" : "Password Login",
      ],
      ["isDirectLogin", String(loginMethod === "sso")],
      ["username", displayUser],
      ["fullUsername", fullName],
      ["domain", windowsUser?.domain ?? "null"],
      ["authType", windowsUser?.authenticationType ?? "null"],
      ["source", windowsUser?.source ?? "ManualSignIn"],
      ["returnCode", String(authResult.dataResponse.returnCode)],
      ["description", authResult.dataResponse.description],
      ["expiresAt", authResult.expiresAt ?? "null"],
      ["authToken", tokenPreview],
    ];

    return (
      <div className="space-y-5">
        <div className="flex items-center gap-3.5 rounded-xl border border-emerald-200 bg-emerald-50/90 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/40">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-semibold text-white">
            {getInitials(displayUser)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm font-semibold text-emerald-950 dark:text-emerald-100">
              {fullName}
            </p>
            <p className="truncate text-xs text-emerald-700 dark:text-emerald-300">
              {loginMethod === "sso"
                ? "Auto-logged in via Windows Auth"
                : "Signed in with credentials"}
            </p>
          </div>
          <span className="shrink-0 rounded-full bg-emerald-600/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
            Logged In
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-4 dark:border-slate-800 dark:bg-slate-900/70">
          <h2 className="mb-3 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-400">
            User &amp; SignIn Details
          </h2>
          <dl className="divide-y divide-slate-200/80 text-sm dark:divide-slate-800">
            {rows.map(([key, value]) => (
              <div
                key={key}
                className="flex items-start justify-between gap-4 py-2 first:pt-0 last:pb-0"
              >
                <dt className="shrink-0 font-mono text-xs text-slate-500 dark:text-slate-400">
                  {key}
                </dt>
                <dd className="break-all text-right font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100 dark:bg-black/60">
            {JSON.stringify(
              {
                windowsUser,
                signIn: {
                  isDirectLogin: loginMethod === "sso",
                  dataResponse: authResult.dataResponse,
                  expiresAt: authResult.expiresAt ?? null,
                  hasAuthToken: Boolean(authResult.authToken),
                },
              },
              null,
              2,
            )}
          </pre>
        </div>

        <button
          type="button"
          onClick={handleSignOut}
          className="flex w-full items-center justify-center rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100"
        >
          Sign out
        </button>
      </div>
    );
  }

  // Fallback Login Screen (shown when Windows user didn't match or auto-login failed)
  return (
    <form onSubmit={handleManualSubmit} className="space-y-4">
      {notice && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          {notice}
        </div>
      )}

      {windowsUser && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
          <span className="truncate text-slate-600 dark:text-slate-300">
            Detected:{" "}
            <strong className="font-mono text-slate-900 dark:text-white">
              {windowsUser.fullUsername}
            </strong>
          </span>
          <button
            type="button"
            onClick={handleRetryAutoLogin}
            className="shrink-0 font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            Retry SSO
          </button>
        </div>
      )}

      <div className="space-y-1.5">
        <label
          htmlFor="username"
          className="block text-sm font-medium text-slate-700 dark:text-slate-300"
        >
          Username / Email
        </label>
        <input
          id="username"
          name="username"
          type="text"
          value={userName}
          onChange={(e) => setUserName(e.target.value)}
          placeholder="user@company.com"
          autoComplete="username"
          className="block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="password"
          className="block text-sm font-medium text-slate-700 dark:text-slate-300"
        >
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter your password"
          autoComplete="current-password"
          className="block w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300"
        >
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="flex w-full items-center justify-center rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
      >
        {submitting ? "Signing in..." : "Sign in"}
      </button>

      {!windowsUser && (
        <button
          type="button"
          onClick={handleRetryAutoLogin}
          className="flex w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          Retry Windows Auto-Login
        </button>
      )}

      <p className="text-center font-mono text-[10px] text-slate-400 dark:text-slate-500">
        POST /api/SignIn (:{GATEWAY_PORT})
      </p>
    </form>
  );
}
