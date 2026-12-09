import axios from "axios";

const baseURL = import.meta.env.VITE_API_URL || "http://localhost:8000";

const api = axios.create({
    baseURL,
    timeout: 15000,
});

api.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401 && localStorage.getItem("token")
            && (!error.config?.accountToken || localStorage.getItem("token") === error.config.accountToken)) {
            localStorage.removeItem("token");
            window.dispatchEvent(new Event("auth:expired"));
        }
        return Promise.reject(error);
    }
);

api.interceptors.request.use((config) => {
    const token = localStorage.getItem("token");
    if (config.accountToken && config.accountToken !== token) throw new axios.CanceledError("Account changed");
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});


export default api;
