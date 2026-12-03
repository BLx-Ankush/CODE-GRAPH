import { issueOtp, verifyOtp } from './otp';
import { sendEmail } from '../notify/email';

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
}

export class AuthError extends Error {}

const SESSION_TTL_MS = 30 * 60 * 1000;

const users: User[] = [
  { id: 'u1', email: 'asha@shop.dev', name: 'Asha', passwordHash: hashPassword('secret1') },
  { id: 'u2', email: 'ravi@shop.dev', name: 'Ravi', passwordHash: hashPassword('secret2') },
];

const sessions = new Map<string, { userId: string; expiresAt: number }>();
let tokenCounter = 0;

export function hashPassword(password: string): string {
  let h = 7;
  for (const ch of password) h = (h * 31 + ch.charCodeAt(0)) % 1_000_000_007;
  return `h${h}`;
}

export function findUserByEmail(email: string): User | undefined {
  return users.find((u) => u.email === email.toLowerCase());
}

export function findUserById(id: string): User | undefined {
  return users.find((u) => u.id === id);
}

function checkCredentials(email: string, password: string): User {
  const user = findUserByEmail(email);
  if (!user || user.passwordHash !== hashPassword(password)) {
    throw new AuthError('Invalid email or password');
  }
  return user;
}

function issueSession(userId: string, now: number): string {
  tokenCounter += 1;
  const token = `t-${userId}-${tokenCounter}`;
  sessions.set(token, { userId, expiresAt: now + SESSION_TTL_MS });
  return token;
}

export function login(email: string, password: string, now = Date.now()): string {
  const user = checkCredentials(email, password);
  return issueSession(user.id, now);
}

export function startTwoFactorLogin(email: string, password: string, now = Date.now()): string {
  const user = checkCredentials(email, password);
  const { challengeId, code } = issueOtp(user.id, now);
  sendEmail(user.email, 'Your Shop sign-in code', `Your sign-in code is ${code}. It expires in 5 minutes.`);
  return challengeId;
}

export function completeTwoFactorLogin(challengeId: string, code: string, now = Date.now()): string {
  const userId = verifyOtp(challengeId, code, now);
  if (!userId) throw new AuthError('Invalid or expired sign-in code');
  return issueSession(userId, now);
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

export function requireUser(token: string, now = Date.now()): User {
  const userId = verifySession(token, now);
  if (!userId) throw new AuthError('Invalid or expired session');
  const user = findUserById(userId);
  if (!user) throw new AuthError('Unknown user');
  return user;
}

export function logout(token: string): void {
  sessions.delete(token);
}
