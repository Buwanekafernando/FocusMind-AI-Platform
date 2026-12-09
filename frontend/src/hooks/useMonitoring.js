import { useContext } from "react";
import MonitoringContext from "../context/monitoringStateContext";

export default function useMonitoring() {
  return useContext(MonitoringContext);
}
