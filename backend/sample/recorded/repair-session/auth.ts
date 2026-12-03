import { createSession, verifySession, endSession } from './session';

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
}

export class AuthError extends Error {}

const users: User[] = [
  { id: 'u1', email: 'asha@shop.dev', name: 'Asha', passwordHash: hashPassword('secret1') },
  { id: 'u2', email: 'ravi@shop.dev', name: 'Ravi', passwordHash: hashPassword('secret2') },
];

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

export function login(email: string, password: string, now = Date.now()): string {
  const user = findUserByEmail(email);
  if (!user || user.passwordHash !== hashPassword(password)) {
    throw new AuthError('Invalid email or password');
  }
  return createSession(user.id, now);
}

export function requireUser(token: string, now = Date.now()): User {
  const userId = verifySession(token, now);
  if (!userId) throw new AuthError('Invalid or expired session');
  const user = findUserById(userId);
  if (!user) throw new AuthError('Unknown user');
  return user;
}

export function logout(token: string): void {
  endSession(token);
}
