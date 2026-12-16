export type AccountRole = "customer" | "owner" | "barber" | "admin";

export interface AuthenticatedUser {
  id: string;
  role: AccountRole;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedUser;
    }
  }
}

export {};
