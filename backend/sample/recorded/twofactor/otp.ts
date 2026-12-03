const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;

interface Challenge {
  userId: string;
  code: string;
  expiresAt: number;
  attempts: number;
}

const challenges = new Map<string, Challenge>();
let challengeCounter = 0;

export function generateCode(seed: number): string {
  return String(100000 + ((seed * 7919 + 17) % 900000));
}

export function issueOtp(userId: string, now = Date.now()): { challengeId: string; code: string } {
  challengeCounter += 1;
  const challengeId = `c-${userId}-${challengeCounter}`;
  const code = generateCode(now + challengeCounter);
  challenges.set(challengeId, { userId, code, expiresAt: now + OTP_TTL_MS, attempts: 0 });
  return { challengeId, code };
}

export function verifyOtp(challengeId: string, code: string, now = Date.now()): string | null {
  const challenge = challenges.get(challengeId);
  if (!challenge) return null;
  if (challenge.expiresAt <= now || challenge.attempts >= MAX_ATTEMPTS) {
    challenges.delete(challengeId);
    return null;
  }
  if (challenge.code !== code) {
    challenge.attempts += 1;
    return null;
  }
  challenges.delete(challengeId);
  return challenge.userId;
}
