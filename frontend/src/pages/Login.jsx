import { ArrowRight, Timer } from "lucide-react";
import ThemeControl from "../components/ThemeControl";
import { useState, useContext } from "react";
import AuthContext from "../context/AuthContext";
import { useNavigate } from "react-router-dom";
import { APP_NAME } from "../config/appConfig";

const Login = () => {
    const { login, register } = useContext(AuthContext);
    const navigate = useNavigate();

    const [isLogin, setIsLogin] = useState(true);
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [pending, setPending] = useState(false);

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError("");

        setNotice("");
        setPending(true);
        try {
            const result = await (isLogin ? login(email, password) : register(email, password));
            if (!result.success) {
                setError(result.message);
            } else if (isLogin) {
                navigate("/dashboard");
            } else {
                setNotice("Account created. Log in to continue.");
                setPassword("");
                setIsLogin(true);
            }
        } finally {
            setPending(false);
        }
    };

    return (
        <div className="login-container">
            <div className="login-visual"><div className="brand"><span className="brand-mark"><Timer size={22} /></span>{APP_NAME}</div><div className="login-message"><p className="eyebrow">Study workspace</p><strong>Make room<br />for focus.</strong><p>Plan a study interval, take a break, and build a routine at your own pace.</p></div></div>
            <div className="login-card">
                <div className="login-theme"><ThemeControl compact /></div>
                <h1>{isLogin ? "Welcome back" : "Create your account"}</h1>
                <p className="subtitle">{isLogin ? "Sign in to your FocusMind workspace." : "Get started with your study workspace."}</p>

                <div className="tabs">
                    <button
                        className={isLogin ? "active" : ""}
                        aria-pressed={isLogin} disabled={pending} onClick={() => { setIsLogin(true); setError(""); setNotice(""); }}
                    >
                        Login
                    </button>
                    <button
                        className={!isLogin ? "active" : ""}
                        aria-pressed={!isLogin} disabled={pending} onClick={() => { setIsLogin(false); setError(""); setNotice(""); }}
                    >
                        Register
                    </button>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label htmlFor="auth-email">Email</label>
                        <input
                            id="auth-email" type="email" autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                        />
                    </div>

                    <div className="form-group">
                        <label htmlFor="auth-password">Password</label>
                        <input
                            id="auth-password" type="password" autoComplete={isLogin ? "current-password" : "new-password"} minLength={isLogin ? undefined : 10}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                        />
                    </div>

                    {error && <p className="error-message" role="alert">{error}</p>}

                    {notice && <p role="status">{notice}</p>}
                    <button type="submit" className="auth-btn" disabled={pending}>
                        {pending ? "Please wait?" : isLogin ? "Log in" : "Create account"} <ArrowRight size={16} />
                    </button>
                </form>
            </div>
        </div>
    );
};

export default Login;
