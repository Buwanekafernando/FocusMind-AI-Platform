import useMonitoring from "../hooks/useMonitoring";
import useNotifications from "../hooks/useNotifications";
import useStudySession from "../hooks/useStudySession";
import { DROWSINESS_MESSAGES } from "../config/drowsinessConfig";

export default function GlobalEyeAlarm() {
  const { cameraConsent, currentAlert, alarmDismissed, alarmNotification, audio, drowsiness } = useMonitoring();
  const recommendations = useNotifications();
  const study = useStudySession();
  return cameraConsent && currentAlert && !alarmDismissed ? <aside className="drowsiness-alert workspace-eye-alarm" role="alert">
          <h3>Take a short break</h3>
          <p>{currentAlert.repeated ? DROWSINESS_MESSAGES.rest : DROWSINESS_MESSAGES.sustained}</p>
          <div>
            <button className="secondary-button" onClick={() => {
              audio.stop();
              if (alarmNotification) recommendations.dismiss(alarmNotification.id);
              drowsiness.dismissEvent(currentAlert.id);
            }}>Dismiss alarm</button>
            <button className="secondary-button" onClick={() => {
              audio.stop();
              if (alarmNotification) recommendations.reportFeedback(alarmNotification.id, "not-sleepy");
              drowsiness.reportIncorrect(currentAlert.id);
              study.recordIncorrectAlert();
            }}>Report incorrect alert</button>
          </div>
        </aside> : null;
}
