import { HeartHandshake, Leaf } from "lucide-react";
import { Link } from "react-router-dom";
import { useMemo, useState } from "react";
import { SUPPORT_CATEGORIES, SUPPORT_MESSAGES } from "../data/supportMessages";
import useNotifications from "../hooks/useNotifications";

const checkinCopy = {
    good: "Continue at a comfortable pace and remember to take breaks.",
    okay: "A steady, comfortable pace is enough. You can take a pause whenever you need one.",
    tired: "Consider taking a short break or ending your session if you need rest.",
    stressed: "You may find it helpful to pause briefly, relax your shoulders and take a few comfortable breaths.",
    preferNot: "No response is needed. Browse the resources here whenever you like.",
};

const WellbeingCenter = () => {
    const [selectedCategory, setSelectedCategory] = useState("all");
    const [checkin, setCheckin] = useState("");
    const [response, setResponse] = useState("");
    const notifications = useNotifications();
    const visibleMessages = useMemo(
        () => selectedCategory === "all"
            ? SUPPORT_MESSAGES
            : SUPPORT_MESSAGES.filter((item) => item.category === selectedCategory),
        [selectedCategory],
    );

    return (
        <div className="page-stack">
            <header className="page-heading">
                <p className="eyebrow">STUDENT WELL-BEING</p>
                <h1>Well-being Center</h1>
                <p>Browse practical, predefined reminders for a balanced study routine.</p>
            </header>

            <section className="content-card wellbeing-checkin" aria-labelledby="wellbeing-checkin-title">
                <h2 id="wellbeing-checkin-title" className="icon-label"><HeartHandshake size={20} /> Optional well-being check-in</h2>
                <p>This is a private, optional reflection. It is not a score or assessment, and your selection is not sent to a server or saved.</p>
                <label>How are you feeling right now? <select value={checkin} onChange={(event) => setCheckin(event.target.value)}><option value="">Skip this check-in</option><option value="good">Feeling good</option><option value="okay">Feeling okay</option><option value="tired">Feeling tired</option><option value="stressed">Feeling stressed</option><option value="preferNot">Prefer not to answer</option></select></label>
                <button className="secondary-button" disabled={!checkin} onClick={() => { setResponse(checkinCopy[checkin]); notifications.ingest({ id: `wellbeing-checkin-${Date.now()}`, type: "WELLBEING_CHECKIN_SUBMITTED", source: "optional-user-checkin", timestamp: Date.now(), metadata: { submitted: true } }); }}>View predefined support</button>
                {response && <p role="status" className="wellbeing-response">{response}</p>}
            </section>

            <div className="section-heading"><h2>Healthy study habits</h2><Link className="text-link" to="/settings">Reminder settings</Link></div>
            <div className="category-filters" aria-label="Support message categories">
                <button className={selectedCategory === "all" ? "filter-button selected" : "filter-button"} aria-pressed={selectedCategory === "all"} onClick={() => setSelectedCategory("all")}>All</button>
                {SUPPORT_CATEGORIES.map((category) => (
                    <button
                        key={category.id}
                        className={selectedCategory === category.id ? "filter-button selected" : "filter-button"}
                        aria-pressed={selectedCategory === category.id} onClick={() => setSelectedCategory(category.id)}
                    >
                        {category.label}
                    </button>
                ))}
            </div>

            <section className="support-grid" aria-live="polite">
                {visibleMessages.map((item) => (
                    <article className="support-card" key={item.id}>
                        <p className="eyebrow">{SUPPORT_CATEGORIES.find((category) => category.id === item.category)?.label}</p>
                        <h2>{item.title}</h2>
                        <p>{item.message}</p>
                    </article>
                ))}
            </section>

            <aside className="support-resources">
                <h2 className="icon-label"><Leaf size={18} /> Support resources</h2>
                <p>FocusMind is a study productivity tool, not a mental health treatment service or a replacement for professional support.</p>
                <p>If you need help, consider speaking with someone you trust or a qualified professional. If you are in immediate danger, contact local emergency services.</p>
            </aside>
        </div>
    );
};

export default WellbeingCenter;
