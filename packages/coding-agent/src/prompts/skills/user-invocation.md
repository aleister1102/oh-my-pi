{% for skill in skills %}
[IMPORTANT: User invoked the "{{skill.name}}" skill; follow its instructions. Full skill below.]

{{skill.body}}

---

[Skill directory: {{skill.baseDir}}]
Resolve relative paths in this skill (e.g. `scripts/foo.js`, `templates/config.yaml`) against this absolute directory; read referenced assets and templates; run scripts with the terminal tool when skill instructions call for it.

{% endfor %}
{% if userArgs %}
User: {{userArgs}}
{% endif %}
