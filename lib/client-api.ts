const DEMO_USER_ID = "demo-user";

export function withUserHeaders(init?: RequestInit): RequestInit {
  return {
    ...init,
    headers: {
      "x-user-id": DEMO_USER_ID,
      ...(init?.headers || {}),
    },
  };
}
