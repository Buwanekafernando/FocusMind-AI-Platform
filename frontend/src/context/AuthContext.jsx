import { createContext, useState, useEffect } from "react";
import { jwtDecode } from "jwt-decode";
import api from "../services/api";

const AuthContext = createContext(null);

function readSession(token) {
    const decoded = jwtDecode(token);
    if (!decoded.sub || !Number.isFinite(decoded.exp) || decoded.exp * 1000 <= Date.now()) throw new Error("Expired session");
    return { user: decoded.email ?? decoded.sub, accountId: decoded.email && /^[a-f0-9]{24}$/.test(decoded.sub) ? decoded.sub : null, token };
}

export const AuthProvider = ({ children }) => {
    const [session, setSession] = useState(() => {
        const token = localStorage.getItem("token");
        if (!token) return null;
        try {
            return readSession(token);
        } catch {
            localStorage.removeItem("token");
            return null;
        }
    });
    const [loading] = useState(false);

    useEffect(() => {
        const handleExpired = () => setSession(null);
        window.addEventListener("auth:expired", handleExpired);
        return () => window.removeEventListener("auth:expired", handleExpired);
    }, []);

    const login = async (email, password) => {
        try {
            const response = await api.post("/api/auth/login", {
                email,
                password
            });

            const { access_token } = response.data;
            const next = readSession(access_token);
            localStorage.setItem("token", access_token);
            setSession(next);

            return { success: true };
        } catch (error) {
            return {
                success: false,
                message: error.response?.data?.detail || "Could not connect. Check your connection and try again."
            };
        }
    };

    const register = async (email, password) => {
        try {
            await api.post("/api/auth/register", {
                email,
                password
            });
            return { success: true };
        } catch (error) {
            return {
                success: false,
                message: error.response?.data?.detail || "Could not connect. Check your connection and try again."
            };
        }
    };

    const logout = () => {
        window.dispatchEvent(new Event("auth:logout"));
        localStorage.removeItem("token");
        setSession(null);
    };

    return (
        <AuthContext.Provider value={{ user: session?.user ?? null, accountId: session?.accountId, token: session?.token, login, register, logout, loading }}>
            {children}
        </AuthContext.Provider>
    );
};

export default AuthContext;
