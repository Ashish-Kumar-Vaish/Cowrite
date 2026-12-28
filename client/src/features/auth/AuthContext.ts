import { createContext } from "react";
import type { AuthState } from "./auth.types";

export const AuthContext = createContext<AuthState | undefined>(undefined);
