const SESSION_TTL_MS = 30 * 60 * 1000;

const sessions = new Map<string, { userId: string; expiresAt: number }>();
let tokenCounter = 0;

export function createSession(userId: string, now = Date.now()): string {
  tokenCounter += 1;
  const token = `t-${userId}-${tokenCounter}`;
  sessions.set(token, { userId, expiresAt: now + SESSION_TTL_MS });
  return token;
}

export function verifySession(token: string, now = Date.now()): string | null {
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= now) {
    sessions.delete(token);
    return null;
  }
  return session.userId;
}

export function endSession(token: string): void {
  sessions.delete(token);
}
