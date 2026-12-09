import { QueryClient, QueryFunction } from "@tanstack/react-query";

import { fetchWithTimeout } from "./fetchWithTimeout";

const API_BASE = "__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__";

/** The error apiRequest throws for a non-2xx answer: the message as before, plus the status. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new ApiError(res.status, `${res.status}: ${text}`);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  headers?: Record<string, string>,
  options: { signal?: AbortSignal } = {},
): Promise<Response> {
  const res = await fetchWithTimeout(`${API_BASE}${url}`, {
    method,
    credentials: "include",
    headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headers },
    body: data ? JSON.stringify(data) : undefined,
    signal: options.signal,
  }, 12000);

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetchWithTimeout(`${API_BASE}${queryKey.join("/")}`, { credentials: "include" }, 12000);

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});