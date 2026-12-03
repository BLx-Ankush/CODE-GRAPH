import { requireUser } from '../auth/auth';

export interface Profile {
  id: string;
  email: string;
  name: string;
}

export function getProfile(token: string): Profile {
  const user = requireUser(token);
  return { id: user.id, email: user.email, name: user.name };
}

export function updateDisplayName(token: string, name: string): Profile {
  const user = requireUser(token);
  const trimmed = name.trim();
  if (trimmed.length < 2) throw new Error('Name must have at least 2 characters');
  user.name = trimmed;
  return getProfile(token);
}
