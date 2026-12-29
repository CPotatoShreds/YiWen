import { useGuide } from "../guide/context";
import { useState, type ReactNode } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import type { ScenarioDraft } from "../types";
import "./SceneRules.css";

export function SceneRules({ scene, children }: { scene: ScenarioDraft; children: ReactNode }) {
  const guide = useGuide();
  const [tab, setTab] = useState(() => guide.step === "opponent" ? 1 : 0);
  return <Tabs.Root className="deck-tabs scene-rules" value={String(tab)} onValueChange={value => {
    setTab(Number(value));
    if (guide.step === "victoryTab" && value === "1") guide.go("opponent");
  }}>
    {children}
    <Tabs.List className="brush-tabs" aria-label="场景">
      <Tabs.Trigger value="0">规则</Tabs.Trigger>
      <Tabs.Trigger value="1">胜利条件</Tabs.Trigger>
    </Tabs.List>
    <div className="judgement">
      {[0, 1].map((index) => (
        <Tabs.Content key={`${tab}-${index}`} forceMount value={String(index)} tabIndex={0}
          className={index === tab ? "scroll enter" : "scroll"} inert={index !== tab}>
          {index === 0 ? (scene.rules.length ? scene.rules : ["无"]).map((line, i) => <p key={i}>{line}</p>) : <>
            <strong>{scene.victory_condition}</strong>
            {scene.judgement_rules.length > 0 && <h3>补充判定</h3>}
            {scene.judgement_rules.map((line, i) => <p key={i}>{line}</p>)}
          </>}
        </Tabs.Content>
      ))}
    </div>
  </Tabs.Root>;
}
