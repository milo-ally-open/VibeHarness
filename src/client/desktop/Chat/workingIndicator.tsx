import { useEffect, useState } from "react";
import { useLocale, type Locale } from "../I18n/i18n.js";
import "./workingIndicator.css";
import "./liveText.css";

const phrases: Record<Locale, readonly string[]> = {
  "zh-CN": [
    "我没有偷懒，正在把线索串起来…",
    "正在燃烧你的 token，努力让每个都物有所值…",
    "让我再想一小会儿，答案快成形了…",
    "正在给思路排队，别让它们插队…",
    "正在检查细节，免得答案少一块拼图…",
    "脑内小齿轮正在转动…",
    "正在翻找最靠谱的那条线索…",
    "先别催，正在把问题拆开看…",
    "正在让想法落地…",
    "正在整理工具带回来的东西…",
    "给我一点时间，把边角也照顾到…",
    "正在把复杂的事讲简单…",
    "思路正在路上，马上到站…",
    "正在核对前后有没有打架…",
    "正在为下一步找最稳的落点…",
    "我还在，正在认真处理…",
    "正在把碎片拼成完整答案…",
    "正在和细节较劲，请稍候…",
    "正在清点已经知道的和还要确认的…",
    "正在让答案少一点废话，多一点用处…",
    "正在给灵感发消息，等它回个话…",
    "正在把问题切成容易消化的小块…",
    "正在检查这条路会不会走进死胡同…",
    "正在给结论找一张结实的椅子…",
    "正在把遗漏的标点也叫来开会…",
    "正在和复杂度讨价还价…",
    "正在把假设放到显微镜下看看…",
    "正在寻找最短且靠谱的路线…",
    "正在让逻辑链上的每一环都扣紧…",
    "正在检查有没有被忽略的小角落…",
    "正在给答案做最后几轮体检…",
    "正在从一堆可能性里挑重点…",
    "正在把脑内的便利贴贴整齐…",
    "正在请细节们依次报到…",
    "正在把弯弯绕绕捋直一点…",
    "正在核对线索有没有互相矛盾…",
    "正在给下一步做个小预演…",
    "正在翻阅刚刚找到的信息…",
    "正在给推论找证据撑腰…",
    "正在把多余的岔路标出来…",
    "正在给问题画一张小地图…",
    "正在检查答案的边界有没有漏洞…",
    "正在把零散信息装进同一个篮子…",
    "正在给思路做一次整理收纳…",
    "正在和那几个棘手细节过招…",
    "正在确认每句话都有来处…",
    "正在把难点逐个点名…",
    "正在为答案挑选合适的表达…",
    "正在核对数字有没有悄悄溜走…",
    "正在检查有没有更简单的解释…",
    "正在把线索按重要程度排好…",
    "正在给结论做压力测试…",
    "正在把思考的进度条握稳…",
    "正在找出最值得先解决的部分…",
    "正在给信息之间的关系画线…",
    "正在检查推导中有没有跳步…",
    "正在把答案里的毛刺磨平…",
    "正在给遗漏项补上位置…",
    "正在确认工具返回的信息能对得上…",
    "正在给思路换个角度再看一眼…",
    "正在把问题的来龙去脉理清…",
    "正在检查是否还有没读到的重点…",
    "正在给 token 安排有意义的工作…",
    "正在把计算的小齿轮调到合适档位…",
    "正在给推理过程做一次校准…",
    "正在将发现整理成可用的建议…",
    "正在检查结论能不能经得起追问…",
    "正在把复杂问题拆成几个小问号…",
    "正在确认每一步都走得稳当…",
    "正在把答案的重点放到最前面…",
    "正在给思路清一清桌面…",
    "正在寻找细节中的关键线索…",
    "正在把相关信息排成一条时间线…",
    "正在检查有没有更合适的方案…",
    "正在给推论里的每个逗号一点时间…",
    "正在把疑点逐个打上标记…",
    "正在确保答案不会半路掉零件…",
    "正在把想到的内容组织成段落…",
    "正在检查这一步和上一步是否一致…",
    "正在给结论做一次交叉核对…",
    "正在把最后几个问题想明白…",
    "正在认真工作，咖啡只是精神上的…",
    "正在给答案扣好最后一颗纽扣…",
    "正在把逻辑里的小石子清走…",
    "正在检查有没有意料之外的情况…",
    "正在把找到的线索串成一条线…",
    "正在给复杂问题做减法…",
    "正在把思路的路标摆清楚…",
    "正在核对细节，请给小齿轮一点时间…",
  ],
  en: [
    "Still here, connecting the dots…",
    "Putting your tokens to work…",
    "Sorting the clues into an answer…",
    "Giving the details another look…",
    "A few gears are turning…",
    "Checking that the pieces fit…",
    "Working through the tricky bits…",
    "Turning findings into something useful…",
    "Making the answer earn its space…",
    "Almost ready to bring this together…",
    "Checking the fine print…",
    "Making sure the clues agree…",
    "Sorting the important bits first…",
    "Giving the logic another pass…",
    "Looking for a simpler explanation…",
    "Checking the numbers twice…",
    "Untangling the tricky parts…",
    "Putting the pieces in order…",
    "Giving the assumptions a closer look…",
    "Finding the shortest reliable route…",
    "Checking for missing details…",
    "Connecting the relevant facts…",
    "Working on the loose ends…",
    "Testing the conclusion…",
    "Reviewing the evidence…",
    "Making the wording clearer…",
    "Checking the edge cases…",
    "Mapping out the next step…",
    "Keeping the reasoning consistent…",
    "Separating clues from noise…",
    "Reading between the lines…",
    "Making a little room for clarity…",
    "Checking the order of things…",
    "Giving the answer a final polish…",
    "Working through the open questions…",
    "Checking what the tools found…",
    "Making sure nothing slips through…",
    "Reviewing the available options…",
    "Giving the details their due…",
    "Organizing the findings…",
    "Looking for a better fit…",
  ],
  ja: [
    "サボっていません。手がかりをつないでいます…",
    "トークンを働かせています…",
    "細部をもう一度確かめています…",
    "考えを整理しています…",
    "情報を答えにまとめています…",
    "もう少しで形になります…",
    "細かい点を確認しています…",
    "手がかりを順番に並べています…",
    "考えのつながりを確認しています…",
    "別の説明も検討しています…",
    "数字をもう一度確かめています…",
    "難しい部分を整理しています…",
    "情報を一つずつ照合しています…",
    "重要な点を拾い上げています…",
    "前提を見直しています…",
    "確かな手順を探しています…",
    "抜けている情報を探しています…",
    "関連する事実をつないでいます…",
    "結論を検証しています…",
    "根拠を確認しています…",
    "表現をわかりやすくしています…",
    "例外を確認しています…",
    "次の手順を考えています…",
    "考えに矛盾がないか確認しています…",
    "必要な情報を選んでいます…",
    "情報の順序を確認しています…",
    "回答を整えています…",
    "残った疑問を調べています…",
    "ツールの結果を確認しています…",
    "細部の見落としを探しています…",
    "選択肢を比較しています…",
    "見つけた情報を整理しています…",
    "もっと簡単な方法を探しています…",
    "考えを文章にまとめています…",
    "大切な点を確認しています…",
    "推論の飛躍を探しています…",
    "答えの妥当性を確かめています…",
    "複雑な問題を分けています…",
    "情報の関係を整理しています…",
    "小さな疑問を解消しています…",
    "もう一度全体を見渡しています…",
  ],
  ko: [
    "쉬는 중이 아니에요. 단서를 연결하고 있어요…",
    "토큰을 열심히 쓰고 있어요…",
    "세부 사항을 다시 확인하고 있어요…",
    "생각을 정리하고 있어요…",
    "찾은 내용을 답으로 묶고 있어요…",
    "곧 답을 정리할게요…",
    "세부 내용을 다시 확인하고 있어요…",
    "단서를 순서대로 정리하고 있어요…",
    "생각의 연결을 확인하고 있어요…",
    "다른 설명도 살펴보고 있어요…",
    "숫자를 다시 확인하고 있어요…",
    "어려운 부분을 풀고 있어요…",
    "정보를 하나씩 대조하고 있어요…",
    "중요한 부분을 찾고 있어요…",
    "전제를 다시 살펴보고 있어요…",
    "확실한 방법을 찾고 있어요…",
    "빠진 정보를 찾고 있어요…",
    "관련된 사실을 연결하고 있어요…",
    "결론을 검증하고 있어요…",
    "근거를 확인하고 있어요…",
    "표현을 더 쉽게 다듬고 있어요…",
    "예외를 확인하고 있어요…",
    "다음 단계를 생각하고 있어요…",
    "생각에 모순이 없는지 살펴봐요…",
    "필요한 정보를 고르고 있어요…",
    "정보의 순서를 확인하고 있어요…",
    "답변을 다듬고 있어요…",
    "남은 의문을 살펴보고 있어요…",
    "도구가 찾은 내용을 확인해요…",
    "놓친 세부 사항을 찾고 있어요…",
    "선택지를 비교하고 있어요…",
    "찾은 내용을 정리하고 있어요…",
    "더 간단한 방법을 찾고 있어요…",
    "생각을 문장으로 정리해요…",
    "중요한 점을 다시 확인해요…",
    "추론에 빠진 단계가 있는지 봐요…",
    "답변이 타당한지 확인해요…",
    "복잡한 문제를 나누고 있어요…",
    "정보 사이의 관계를 정리해요…",
    "작은 의문을 해결하고 있어요…",
    "전체 내용을 다시 살펴봐요…",
  ],
};

const thinkingLabels: Record<Locale, string> = {
  "zh-CN": "正在思考",
  en: "Thinking",
  ja: "考え中",
  ko: "생각 중",
};

/** Pick uniformly from the available phrases, excluding the previous one. */
export function randomPhraseIndex(count: number, previous?: number): number {
  if (count <= 1) return 0;
  if (previous === undefined || previous < 0 || previous >= count) return Math.floor(Math.random() * count);
  const index = Math.floor(Math.random() * (count - 1));
  return index >= previous ? index + 1 : index;
}

export function WorkingIndicator() {
  const locale = useLocale();
  const [phraseIndex, setPhraseIndex] = useState(-1);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let swap: number | undefined;
    let timer: number;
    const rotate = () => {
      setLeaving(true);
      swap = window.setTimeout(() => {
        setPhraseIndex((index) => randomPhraseIndex(phrases[locale].length, index));
        setLeaving(false);
      }, 280);
    };
    const first = window.setTimeout(() => {
      rotate();
      timer = window.setInterval(rotate, 7200);
    }, 10000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      if (swap !== undefined) window.clearTimeout(swap);
    };
  }, [locale]);

  const localized = phrases[locale];
  const phrase = phraseIndex < 0 ? thinkingLabels[locale] : localized[phraseIndex % localized.length]!;
  const segments = locale === "en" ? phrase.match(/\S+\s*/gu) ?? [] : Array.from(phrase);
  return <div className="mc-working-indicator">
    <span className="mc-working-indicator__copy" data-leaving={leaving} key={`${locale}:${phraseIndex % localized.length}`}>
      <span className="mc-working-indicator__sr">{phrase}</span>
      <span aria-hidden="true">{segments.map((segment, index) => <span
        className="mc-working-indicator__glyph"
        style={{ animationDelay: `${Math.min(index, 28) * 48}ms` }}
        key={`${index}:${segment}`}
      >{segment}</span>)}</span>
    </span>
  </div>;
}
