import { createContext, useContext } from "react";

export const AccountStudyContext = createContext(null);
export const useAccountStudy = () => useContext(AccountStudyContext);
