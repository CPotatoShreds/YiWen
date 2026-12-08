import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { BookIcon, ScrollIcon, TargetIcon } from "../components/icons";
import { SealStamp } from "../components/Ornaments";

/** 登录后首页：居中问候，三个入口；底景水墨山水由 App 统一铺。 */
export default function Home() {
  const { user } = useAuth();
  return (
    <section className={user ? "home-gate is-member" : "home-gate"}>
      <span className="home-gate__seal" aria-hidden="true">
        <SealStamp char="异" size={44} />
      </span>
      <h1 className="section-title">{user ? `欢迎回来，${user.username}` : "异闻录"}</h1>
      <div className="home-gate__actions">
        <Link className="home-gate__choice" to="/tutorial">
          <TargetIcon size={20} />
          <strong>蓑翁引路</strong>
          <span>山道遇匪，试一场推演</span>
        </Link>
        {user && <Link className="home-gate__choice" to="/levels">
          <TargetIcon size={20} />
          <strong>关卡模式</strong>
          <span>逐关试术</span>
        </Link>}
        <Link className="home-gate__choice" to="/scenarios">
          <ScrollIcon size={20} />
          <strong>小天下集</strong>
          <span>天下异闻，尽汇于此</span>
        </Link>
        <Link className="home-gate__choice" to="/yiwenlu">
          <BookIcon size={20} />
          <strong>异闻录</strong>
          <span>{user ? "奇人奇术，化为己用" : "登录后新建奇人或奇术"}</span>
        </Link>
      </div>
    </section>
  );
}
