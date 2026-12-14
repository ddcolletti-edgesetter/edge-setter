/**
 * The fan's team pick, shared by the shell (accent) and the home page (picker,
 * "Your team" first). localStorage only, via teamTheme's wrapped calls.
 */
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { demoTrack } from "./analytics";
import { isTeamCode, readTeamPick, writeTeamPick } from "./teamTheme";

interface DemoTeamState {
  team: string | null;
  /** A team code, or null for the league view. */
  setTeam: (code: string | null) => void;
}

const DemoTeamContext = createContext<DemoTeamState>({ team: null, setTeam: () => {} });

export function DemoTeamProvider({ children }: { children: ReactNode }) {
  const [team, setTeamState] = useState<string | null>(() => readTeamPick());
  const setTeam = useCallback((code: string | null) => {
    const next = isTeamCode(code) ? code : null;
    setTeamState(next);
    writeTeamPick(next);
    // The pick event carries the team code and demo=true, nothing else.
    if (next) demoTrack("demo_team_pick", { team: next });
  }, []);
  return <DemoTeamContext.Provider value={{ team, setTeam }}>{children}</DemoTeamContext.Provider>;
}

export const useDemoTeam = () => useContext(DemoTeamContext);
