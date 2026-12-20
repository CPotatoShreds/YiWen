import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { SealStamp } from "../components/Ornaments";

/** 登录后首页：居中问候，三个入口；底景水墨山水由 App 统一铺。 */
export default function Home() {
  const { user } = useAuth();
  return (
    <section className="home-gate">
      <span className="home-gate__seal" aria-hidden="true">
        <SealStamp char="异" size={44} />
      </span>
      <h1 className="section-title">{`欢迎回来，${user?.username}`}</h1>
      <div className="home-gate__actions">
        <Link className="home-gate__choice" to="/levels">
          <i className="ink-picture art-levels" aria-hidden="true" />
          <strong>关卡模式</strong>
          <span>逐关试术</span>
        </Link>
        <Link className="home-gate__choice" to="/scenarios">
          <i className="ink-picture art-volumes" aria-hidden="true" />
          <strong>小天下集</strong>
          <span>天下异闻，尽汇于此</span>
        </Link>
        <Link className="home-gate__choice" to="/yiwenlu">
          <i className="ink-picture art-codex" aria-hidden="true" />
          <strong>异闻录</strong>
          <span>奇人奇术，化为己用</span>
        </Link>
      </div>
    </section>
  );
}
