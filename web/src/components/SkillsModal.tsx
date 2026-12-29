import { useEffect, useState } from "react";
import { ArrowLeft, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { SkillImport } from "./SkillImport";
import type { Skill, SkillInstall } from "../types";
import { cn } from "../utils";
import { skillIcon } from "./icons";
import { Field, Modal, Spinner, Toggle } from "./ui";

interface SkillDraft {
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
}

const EMPTY_DRAFT: SkillDraft = {
  name: "",
  description: "",
  instructions: "",
  enabled: true,
};

interface SkillsModalProps {
  open: boolean;
  skills: Skill[];
  onClose: () => void;
  onToggle: (skill: Skill, enabled: boolean) => Promise<void>;
  onSave: (draft: SkillDraft, id?: string) => Promise<void>;
  project:string;
  onInstall:(input:SkillInstall)=>Promise<void>;
  onUse:(name:string)=>void;
  onDelete: (skill: Skill) => Promise<void>;
  onNotify: (message: string, kind?: "info" | "error" | "success") => void;
}

export function SkillsModal({
  open,
  skills,
  onClose,
  onToggle,
  onSave,
  project, onInstall, onUse,
  onDelete,
  onNotify,
}: SkillsModalProps) {
  const [mode, setMode] = useState<"list" | "edit">("list");
  const [editing, setEditing] = useState<Skill | null>(null);
  const [draft, setDraft] = useState<SkillDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [search,setSearch]=useState("");
  useEffect(() => {
    if (!open) return;
    setSearch("");
    setMode("list");
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setError("");
    setConfirmId(null);
  }, [open]);

  const startCreate = () => {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setError("");
    setMode("edit");
  };

  const startEdit = (skill: Skill) => {
    setEditing(skill);
    setDraft({
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      enabled: skill.enabled,
    });
    setError("");
    setMode("edit");
  };

  const save = async () => {
    if (!draft.name.trim()) {
      setError("Укажите название навыка");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(draft, editing?.id);
      setMode("list");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (skill: Skill, enabled: boolean) => {
    setBusyId(skill.id);
    try {
      await onToggle(skill, enabled);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (skill: Skill) => {
    setBusyId(skill.id);
    try {
      await onDelete(skill);
      setConfirmId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const active = (skill:Skill) => skill.enabled && (!skill.project || skill.project===project);
  const enabledCount = skills.filter(active).length;
  const visible = skills.filter(s=>[s.name,s.description].join(" ").toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        mode === "edit" ? (
          <span className="modal-title-inline">
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => setMode("list")}
              aria-label="Назад"
            >
              <ArrowLeft size={15} />
            </button>
            {editing ? "Изменить навык" : "Новый навык"}
          </span>
        ) : (
          "Навыки"
        )
      }
      subtitle={
        mode === "edit"
          ? "После включения выберите «В чат» для вызова"
          : `Включено ${enabledCount} из ${skills.length}`
      }
      width={720}
      footer={
        mode === "edit" ? (
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setMode("list")}
              disabled={saving}
            >
              Отмена
            </button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? <Spinner size={14} /> : null}
              Сохранить
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Закрыть
          </button>
        )
      }
    >
      {mode === "list" ? (
        <>
          <div className="skills-top">
            <p className="settings-desc">
              Навык — это набор инструкций для агента. Включайте те, которые подходят текущей задаче.
              Инструменты (поиск, файлы, команды) настраиваются отдельно.
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={startCreate}>
              <Plus size={14} /> Новый навык
            </button>
          </div>

          <SkillImport project={project} onInstall={onInstall} skills={skills} />
          <div className="skill-install-row">
            <input type="search" placeholder="Поиск по названию и описанию" aria-label="Поиск навыков"
              value={search} onChange={event=>setSearch(event.target.value)}/>
          </div>
          <p className="settings-hint">«В чат» вставляет вызов в черновик. Для пользовательских навыков выберите GGUF или подтвердите передачу локальному серверу модели.</p>
          {!visible.length && <p className="settings-desc">Ничего не найдено</p>}
          <div className="skill-list">
            {visible.map((skill) => {
              const Icon = skillIcon(skill.icon);
              return (
                <div className={cn("skill-card", !active(skill) && "is-disabled")} key={skill.id}>
                  <span className="skill-icon">
                    <Icon size={17} />
                  </span>
                  <div className="skill-text">
                    <div className="skill-name">
                      {skill.name}
                      {skill.builtin ? <span className="skill-badge">встроенный</span> : null}
                    </div>
                    <div className="skill-desc">{skill.description || "Без описания"}</div>
                    {skill.source && <div className="skill-desc">{skill.source} · {skill.project || "Все проекты"}</div>}
                  </div>
                  <div className="skill-actions">
                    {active(skill) && <button className="btn btn-ghost btn-xs" type="button"
                      onClick={()=>onUse(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill.name) ? skill.name : skill.id)}>В чат</button>}
                    {!skill.builtin ? (
                      <>
                        {!skill.fingerprints && <button
                          type="button"
                          className="icon-btn icon-btn-sm"
                          onClick={() => startEdit(skill)}
                          title="Изменить"
                        >
                          <Pencil size={14} />
                        </button>}
                        {confirmId === skill.id ? (
                          <span className="inline-confirm">
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              onClick={() => remove(skill)}
                              disabled={busyId === skill.id}
                            >
                              Удалить
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => setConfirmId(null)}
                            >
                              Нет
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            onClick={() => setConfirmId(skill.id)}
                            title="Удалить"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </>
                    ) : null}
                    <span className={cn("skill-toggle", busyId === skill.id && "is-busy")}>
                      <Toggle
                        checked={skill.enabled}
                        onChange={(value) => toggle(skill, value)}
                        disabled={busyId === skill.id}
                        label={`Включить навык ${skill.name}`}
                      />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="skill-editor">
          <Field label="Название" htmlFor="skill-name">
            <input
              id="skill-name"
              autoFocus
              value={draft.name}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
              placeholder="Например, Работа с документацией"
            />
          </Field>
          <Field
            label="Описание"
            hint="Коротко объясните, для чего навык. Это видно в списке."
            htmlFor="skill-desc"
          >
            <input
              id="skill-desc"
              value={draft.description}
              onChange={(event) =>
                setDraft((current) => ({ ...current, description: event.target.value }))
              }
              placeholder="Ищет ответы в официальной документации и цитирует разделы"
            />
          </Field>
          <Field
            label="Инструкции для модели"
            hint="Пишите конкретные правила: что делать, чего избегать, как оформлять ответ."
            htmlFor="skill-instructions"
          >
            <textarea
              id="skill-instructions"
              rows={9}
              value={draft.instructions}
              onChange={(event) =>
                setDraft((current) => ({ ...current, instructions: event.target.value }))
              }
              placeholder="Сначала найди официальную документацию. Проверь версию. Ссылайся на разделы. Не выдумывай API."
            />
          </Field>
          <div className="skill-enable-row">
            <div>
              <div className="switch-row-title">Включить навык</div>
              <div className="switch-row-desc">Разрешить явный вызов в чате с локальной моделью</div>
            </div>
            <Toggle
              checked={draft.enabled}
              onChange={(checked) => setDraft((current) => ({ ...current, enabled: checked }))}
            />
          </div>
          {error ? <div className="inline-error">{error}</div> : null}
          <div className="skill-editor-note">
            <Sparkles size={14} />
            <span>
              Навыки не выполняют код сами по себе. Они направляют модель и работают вместе с
              инструментами.
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
}
