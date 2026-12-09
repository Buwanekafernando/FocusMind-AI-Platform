import { useRef, useState } from "react";
import { useAccountStudy } from "../context/accountStudyState";

export default function MonitoringPrivacySettings() {
  const account = useAccountStudy();
  const privacy = account?.monitoringPrivacy;
  const [days, setDays] = useState(null);
  const dialog = useRef(null);
  if (!privacy) return null;
  const { consent, pending, notice, change } = privacy;
  const retention = days ?? consent?.retention_days ?? 30;
  return <div className="page-stack">
    <h3>Monitoring history</h3>
    <p>Camera analysis runs in your browser. History is optional and separate from camera and background permissions. Enabling it saves derived coverage, eye-closure events and expression counts after consent. Webcam frames and facial landmarks stay on your device.</p>
    {consent?.available === false && <p role="status">History collection is unavailable on this server. Live camera monitoring and ordinary session history are still available.</p>}
    {!consent && !pending && <p role="status">Monitoring history preferences are currently unavailable.</p>}
    <label>Retention <select disabled={!consent?.available || pending} value={retention} onChange={(event) => setDays(Number(event.target.value))}>
      {[7, 30, 90].map((value) => <option key={value} value={value}>{value} days</option>)}
    </select></label>
    <div className="control-actions">
      {consent?.enabled ? <>
        <button type="button" className="secondary-button" disabled={pending || retention === consent.retention_days} onClick={() => void change("put", { enabled: true, retention_days: retention })}>Save retention</button>
        <button type="button" className="secondary-button" disabled={pending} onClick={() => void change("put", { enabled: false })}>Revoke monitoring history consent</button>
      </> : <button type="button" className="secondary-button" disabled={!consent?.available || pending}
        onClick={() => void change("put", { enabled: true, retention_days: retention })}>Enable monitoring history</button>}
      <button type="button" className="secondary-button" disabled={pending || !consent} onClick={() => dialog.current.showModal()}>Delete monitoring history</button>
    </div>
    <p>Revocation stops new collection and uploads. Earlier records remain available until their retention deadlines. Deletion permanently removes saved monitoring history and also revokes consent.</p>
    <p>Voluntary well-being check-in history is unavailable.</p>
    {account.consents?.wellbeing && <div>
      <button type="button" className="secondary-button" onClick={() => void account.changeHistory("wellbeing", false)}>Revoke prior well-being history permission</button>
      {account.notice && <p role="status">{account.notice}</p>}
    </div>}
    {(notice || pending) && <p role="status">{pending ? "Updating monitoring history preferences..." : notice}</p>}
    <dialog className="workspace-dialog" ref={dialog} aria-labelledby="erase-monitoring-title">
      <h2 id="erase-monitoring-title">Delete monitoring history?</h2>
      <p>This permanently removes saved monitoring measurements and revokes consent. Your study timer records remain available.</p>
      <div className="control-actions">
        <button type="button" className="secondary-button" onClick={() => dialog.current.close()}>Keep history</button>
        <button type="button" className="primary-link" onClick={() => { dialog.current.close(); void change("delete"); }}>Delete and revoke</button>
      </div>
    </dialog>
  </div>;
}
