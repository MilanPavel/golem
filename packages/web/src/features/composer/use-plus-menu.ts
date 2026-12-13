import { invocableSkills } from "@golem/view";
import { useMemo, useState } from "react";
import { useDataList, useNavigate, useSkillList } from "../../store/page-context.tsx";
import { dataPath, settingsPath } from "../../store/router.ts";
import type { PlusMenuData } from "./plus-menu.tsx";

/**
 * What the + menu lists: the skills a folder sees and the data sources. They are fetched once the
 * menu has been opened. `cwd` is the folder whose skills the menu names.
 */
export function usePlusMenu(cwd: string | null): PlusMenuData {
  const [wanted, setWanted] = useState(false);
  const skills = useSkillList(cwd, wanted);
  const sources = useDataList(wanted);
  const navigate = useNavigate();
  const skillRows = useMemo(
    () => invocableSkills(skills.data?.skills ?? []).map((skill) => ({ name: skill.name, note: skill.description })),
    [skills.data],
  );
  const answer = sources.data;
  const sourceRows = useMemo(
    () => (answer?.status === "ready" ? answer.data.sources.filter((source) => source.status !== "error").map((source) => ({ name: source.name, note: source.kind })) : []),
    [answer],
  );
  return {
    onOpenChange: (open) => {
      if (open) setWanted(true);
    },
    skills: { rows: skillRows, loading: wanted && skills.isPending, more: { label: "All skills…", onSelect: () => navigate(settingsPath("skills")) } },
    sources: { rows: sourceRows, loading: wanted && sources.isPending, more: { label: "Manage sources…", onSelect: () => navigate(dataPath()) } },
  };
}
