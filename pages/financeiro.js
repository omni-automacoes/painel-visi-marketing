/**
 * financeiro.js — Página de Gestão Financeira com Integração Supabase
 */

import { today, staggerAnimation } from '../js/utils.js';
import { FinanceiroReceitas, FinanceiroDespesas, FinanceiroMensalidadesIgnoradas, FinanceiroCaixaInicial, FinanceiroDemonstrativoAjustes, Clientes } from '../js/db.js';
import UserStore from '../js/userStore.js';

// ── Helper de Período Atual e Gerador Dinâmico ──────────────────────
function _getCurrentPeriod() {
  const monthList = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];
  const today = new Date();
  return `${monthList[today.getMonth()]} ${today.getFullYear()}`;
}

function _generatePeriods() {
  const monthList = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];
  const periods = [];
  const today = new Date();
  
  // Gera os últimos 6 meses e os próximos 5 meses (total 12 meses móveis)
  for (let i = -6; i <= 5; i++) {
    const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
    const label = `${monthList[d.getMonth()]} ${d.getFullYear()}`;
    periods.push(label);
  }
  return periods;
}

// ── Estado ─────────────────────────────────────────────────────────
let _state = {
  receitas: [],
  despesas: [],
  clientes: [],
  ignoradas: new Set(),   // 'clienteId|YYYY-MM' — mensalidades excluídas que não devem ser recriadas
  selectedPeriod: _getCurrentPeriod(),
  caixa: null,            // { data_inicio, saldo_inicial }, ou null enquanto não for definido
  ajustes: [],            // correções manuais do demonstrativo: [{ mes, entradas, saidas, inadimplencia }]
  demonstrativo: 'previsto', // visão do demonstrativo mensal: 'previsto' ou 'realizado'
  erroCarga: false,
  abas: _abasLimpas(),    // filtro, busca e seleção das abas Receber e Pagar
};

function _abasLimpas() {
  const limpa = () => ({ filtro: 'todos', busca: '', sel: new Set() });
  return { receita: limpa(), despesa: limpa() };
}

// Mês ('YYYY-MM') de uma data de vencimento, no mesmo critério da sincronização
function _periodoKey(vencimentoIso) {
  const d = new Date(vencimentoIso);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Exclui uma receita. Se for a mensalidade de um cliente, registra que o mês foi
 * excluído de propósito — senão a sincronização automática a recria na hora.
 */
async function _excluirReceita(receita) {
  const ehMensalidade = receita && receita.cliente_id && receita.data_vencimento
    && receita.receita_descricao === 'Mensalidade';

  if (ehMensalidade) {
    const periodo = _periodoKey(receita.data_vencimento);
    const { error } = await FinanceiroMensalidadesIgnoradas.add(receita.cliente_id, periodo);
    if (error) return { error };
    _state.ignoradas.add(`${receita.cliente_id}|${periodo}`);
  }
  return FinanceiroReceitas.delete(receita.receita_id);
}

/**
 * Pergunta se o cliente deve ser desativado junto com a exclusão da mensalidade.
 * Resolve com null (cancelou), { desativar: false } ou
 * { desativar: true, data, receitaPerdida, motivo } (dados do churn).
 */
function _perguntarDesativarCliente(receita, cliente, qtdFuturas) {
  return new Promise(resolve => {
    const hojeIso = new Date().toISOString().split('T')[0];
    const valorSugerido = Number(cliente.cliente_mensalidade || receita.receita_valor || 0);

    const overlay = document.createElement('div');
    overlay.className = 'fin-dz-overlay';
    overlay.innerHTML = `
      <div class="fin-dz-card" role="dialog" aria-modal="true">
        <div class="fin-modal-header">
          <h3 class="fin-modal-title">Excluir mensalidade</h3>
          <button class="fin-modal-close" data-dz="cancelar" title="Fechar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div data-dz-etapa="1">
          <p class="fin-dz-text">Você vai excluir a mensalidade de <strong>${_esc(cliente.cliente_nome)}</strong> (${_fmtBRL(receita.receita_valor)} · ${_formatISODate(receita.data_vencimento)}).</p>
          <p class="fin-dz-text">Quer também <strong>desativar este cliente</strong> para que não sejam geradas cobranças futuras?</p>
          <div class="fin-dz-actions">
            <button class="btn btn-ghost" data-dz="cancelar">Cancelar</button>
            <button class="btn btn-ghost" data-dz="so-excluir">Só excluir a mensalidade</button>
            <button class="btn" data-dz="ir-desativar" style="background:#EF4444; border-color:#EF4444; color:#FFF;">Excluir e desativar cliente</button>
          </div>
        </div>

        <div data-dz-etapa="2" style="display:none;">
          <p class="fin-dz-text">O cliente será marcado como <strong>Desativado</strong> e o churn será registrado (entra nos relatórios de churn).${qtdFuturas === 1 ? ' A <strong>mensalidade pendente futura</strong> deste cliente também será excluída.'
  : qtdFuturas > 1 ? ` As <strong>${qtdFuturas} mensalidades pendentes futuras</strong> deste cliente também serão excluídas.` : ''}</p>
          <div class="fin-form-row">
            <div class="fin-form-group">
              <label class="fin-form-label" for="fin-dz-data">Data do churn</label>
              <input class="fin-form-input" id="fin-dz-data" type="date" value="${hojeIso}" />
            </div>
            <div class="fin-form-group">
              <label class="fin-form-label" for="fin-dz-receita">Receita perdida (R$)</label>
              <input class="fin-form-input" id="fin-dz-receita" type="text" inputmode="decimal" autocomplete="off" value="${valorSugerido ? _valorParaCampo(valorSugerido) : ''}" />
            </div>
          </div>
          <div class="fin-form-group">
            <label class="fin-form-label" for="fin-dz-motivo">Motivo do churn</label>
            <input class="fin-form-input" id="fin-dz-motivo" type="text" maxlength="120" placeholder="Ex: Preço, concorrência, resultado…" />
          </div>
          <div class="fin-dz-actions">
            <button class="btn btn-ghost" data-dz="voltar">Voltar</button>
            <button class="btn" data-dz="confirmar" style="background:#EF4444; border-color:#EF4444; color:#FFF;">Confirmar e excluir</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    _ligarCampoValor(overlay.querySelector('#fin-dz-receita'));

    const encerrar = (resultado) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(resultado);
    };
    const onKey = (e) => { if (e.key === 'Escape') encerrar(null); };
    document.addEventListener('keydown', onKey, true);

    const etapa = (n) => overlay.querySelectorAll('[data-dz-etapa]').forEach(el => {
      el.style.display = el.dataset.dzEtapa === String(n) ? '' : 'none';
    });

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) return encerrar(null);
      const acao = e.target.closest('[data-dz]')?.dataset.dz;
      if (acao === 'cancelar')      return encerrar(null);
      if (acao === 'so-excluir')    return encerrar({ desativar: false });
      if (acao === 'ir-desativar')  return etapa(2);
      if (acao === 'voltar')        return etapa(1);
      if (acao === 'confirmar') {
        const data = overlay.querySelector('#fin-dz-data').value;
        if (!data) { overlay.querySelector('#fin-dz-data').focus(); return; }
        encerrar({
          desativar: true,
          data,
          receitaPerdida: _lerValorBR(overlay.querySelector('#fin-dz-receita').value) || null,
          motivo: overlay.querySelector('#fin-dz-motivo').value.trim() || null,
        });
      }
    });
  });
}

/**
 * Fluxo de exclusão de receita. Para a mensalidade de um cliente ativo, oferece
 * desativar o cliente (churn) para parar de gerar cobranças. Retorna
 * { cancelado: true } se o usuário desistiu, ou o resultado da exclusão ({ error }).
 */
async function _fluxoExcluirReceita(receita) {
  const cliente = (_state.clientes || []).find(c => Number(c.cliente_id) === Number(receita.cliente_id));
  const oferecerDesativar = receita.receita_descricao === 'Mensalidade' && cliente
    && cliente.cliente_status === 'Ativado' && !cliente.cliente_churn;

  if (!oferecerDesativar) {
    if (!confirm('Deseja realmente excluir esta receita?')) return { cancelado: true };
    return _excluirReceita(receita);
  }

  const futuras = (_state.receitas || []).filter(f =>
    f.receita_id !== receita.receita_id
    && Number(f.cliente_id) === Number(cliente.cliente_id)
    && f.receita_descricao === 'Mensalidade'
    && (f.receita_status || '').trim().toLowerCase() === 'pendente'
    && f.data_vencimento && new Date(f.data_vencimento) > new Date(receita.data_vencimento)
  );

  const escolha = await _perguntarDesativarCliente(receita, cliente, futuras.length);
  if (!escolha) return { cancelado: true };

  if (escolha.desativar) {
    const { error } = await Clientes.registrarChurn(cliente.cliente_id, escolha.data, escolha.receitaPerdida, escolha.motivo);
    if (error) return { error };
    Object.assign(cliente, {
      cliente_churn: true, data_churn: escolha.data, receita_perdida: escolha.receitaPerdida,
      motivo_churn: escolha.motivo, cliente_status: 'Desativado',
    });
    const { error: errFuturas } = await FinanceiroReceitas.deleteMany(futuras.map(f => f.receita_id));
    if (errFuturas) return { error: errFuturas };
  }
  return _excluirReceita(receita);
}

// ── Helpers ─────────────────────────────────────────────────────────
function _fmtBRL(val) {
  const num = parseFloat(val || 0);
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function _esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _formatISODate(isoString) {
  if (!isoString) return '-';
  const match = String(isoString).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '-';
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const year = d.getUTCFullYear();
    return `${day}/${month}/${year}`;
  } catch (e) {
    return '-';
  }
}

function _toInputDate(isoString) {
  if (!isoString) return '';
  const match = String(isoString).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const year = d.getUTCFullYear();
    return `${year}-${month}-${day}`;
  } catch (e) {
    return '';
  }
}

function _getPreviousPeriod(periodStr) {
  const monthList = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];
  const parts = periodStr.split(' ');
  if (parts.length < 2) return null;
  const monthName = parts[0];
  const year = parseInt(parts[1], 10);
  const monthIdx = monthList.indexOf(monthName);
  if (monthIdx === -1) return null;

  let prevMonthIdx = monthIdx - 1;
  let prevYear = year;
  if (prevMonthIdx < 0) {
    prevMonthIdx = 11;
    prevYear -= 1;
  }
  return `${monthList[prevMonthIdx]} ${prevYear}`;
}

function _shiftDateToPeriod(dateStr, targetPeriod) {
  if (!dateStr) return null;
  const monthMap = {
    "Janeiro": 0, "Fevereiro": 1, "Março": 2, "Abril": 3, "Maio": 4, "Junho": 5,
    "Julho": 6, "Agosto": 7, "Setembro": 8, "Outubro": 9, "Novembro": 10, "Dezembro": 11
  };
  const parts = targetPeriod.split(' ');
  const targetMonthName = parts[0];
  const targetYear = parseInt(parts[1], 10);
  const targetMonthIdx = monthMap[targetMonthName];

  const date = new Date(dateStr);
  const day = date.getUTCDate();

  const safeDate = new Date(Date.UTC(targetYear, targetMonthIdx, day));
  if (safeDate.getUTCMonth() !== targetMonthIdx) {
    const lastDay = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
    return `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T12:00:00.000Z`;
  }
  return `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00.000Z`;
}

function _addMonths(dateStr, monthsCount) {
  if (!dateStr) return null;
  const date = new Date(dateStr);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();

  const targetMonth = month + monthsCount;
  const dummyDate = new Date(Date.UTC(year, targetMonth, 1));
  const targetYear = dummyDate.getUTCFullYear();
  const targetMonthIdx = dummyDate.getUTCMonth();

  const safeDate = new Date(Date.UTC(targetYear, targetMonthIdx, day));
  if (safeDate.getUTCMonth() !== targetMonthIdx) {
    const lastDay = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
    return `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T12:00:00.000Z`;
  }
  return `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00.000Z`;
}

function _getDefaultDueDateForPeriod(periodStr) {
  const monthMap = {
    "Janeiro": 0, "Fevereiro": 1, "Março": 2, "Abril": 3, "Maio": 4, "Junho": 5,
    "Julho": 6, "Agosto": 7, "Setembro": 8, "Outubro": 9, "Novembro": 10, "Dezembro": 11
  };
  const parts = periodStr.split(' ');
  const monthName = parts[0];
  const year = parseInt(parts[1], 10);
  const monthIdx = monthMap[monthName];

  // Define por padrão o dia 10 do mês selecionado
  return `${year}-${String(monthIdx + 1).padStart(2, '0')}-10T12:00:00.000Z`;
}

// Toast Inteligente
function _showToast(message) {
  if (!document.getElementById('fin-toast-style')) {
    const style = document.createElement('style');
    style.id = 'fin-toast-style';
    style.textContent = `
      .fin-toast-container {
        position: fixed; bottom: 24px; right: 24px; z-index: 99999;
        display: flex; flex-direction: column; gap: 8px; pointer-events: none;
      }
      .fin-toast {
        background: #111; border: 1px solid rgba(26, 206, 238, 0.25);
        color: #fff; padding: 12px 20px; border-radius: 10px; font-size: 13px;
        font-weight: 600; box-shadow: 0 10px 30px rgba(0,0,0,0.5);
        display: flex; align-items: center; gap: 10px;
        animation: finToastIn 0.35s cubic-bezier(0.34, 1.56, 0.64, 1) both;
        pointer-events: auto;
      }
      @keyframes finToastIn {
        from { opacity: 0; transform: translateY(20px) scale(0.9); }
        to   { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes finToastOut {
        from { opacity: 1; transform: translateY(0) scale(1); }
        to   { opacity: 0; transform: translateY(-20px) scale(0.9); }
      }
    `;
    document.head.appendChild(style);
  }

  let container = document.querySelector('.fin-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'fin-toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = 'fin-toast';
  toast.innerHTML = `<span style="color:var(--cyan)">⚡</span> <span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'finToastOut 0.25s ease forwards';
    setTimeout(() => toast.remove(), 250);
  }, 2800);
}

// Renderizador dos campos dinâmicos do modal de criação
function _renderModalDynamicFields(tipo) {
  const container = document.getElementById('fin-modal-dynamic-fields');
  if (!container) return;

  if (tipo === 'receita') {
    const clientsOptions = _state.clientes.map(c => `<option value="${c.cliente_id}">${_esc(c.cliente_nome)}</option>`).join('');
    container.innerHTML = `
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-form-cliente">Cliente Associado</label>
        <select class="fin-form-input" id="fin-form-cliente">
          <option value="">-- Lançamento Avulso (Sem Vínculo) --</option>
          ${clientsOptions}
        </select>
      </div>
      <div class="fin-form-group" id="fin-nome-avulso-group">
        <label class="fin-form-label" for="fin-nome-avulso">Nome do Cliente / Identificador</label>
        <input class="fin-form-input" id="fin-nome-avulso" placeholder="Ex: Cliente Avulso Ltda" required />
      </div>
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-desc">Descrição da Receita</label>
        <input class="fin-form-input" id="fin-desc" placeholder="Ex: Mensalidade, Setup..." required />
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-valor" id="fin-valor-label">Valor (R$)</label>
          <input class="fin-form-input" id="fin-valor" type="text" inputmode="decimal" autocomplete="off" placeholder="Ex: 1500" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-tipo-fat">Tipo</label>
          <select class="fin-form-input" id="fin-tipo-fat">
            <option value="Recorrente">Recorrente</option>
            <option value="Pontual">Pontual</option>
          </select>
        </div>
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-venc">Vencimento</label>
          <input class="fin-form-input" id="fin-venc" type="date" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-status">Status</label>
          <select class="fin-form-input" id="fin-status">
            <option value="Pendente">Pendente</option>
            <option value="Pago">Pago</option>
            <option value="Atrasado">Atrasado</option>
            <option value="Cancelado">Cancelado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-group" id="fin-rec-pag-group" style="display:none;">
        <label class="fin-form-label" for="fin-rec-pag">Data de Recebimento</label>
        <input class="fin-form-input" id="fin-rec-pag" type="date" />
      </div>
    `;
  } else {
    container.innerHTML = `
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-desc">Fornecedor / Despesa</label>
        <input class="fin-form-input" id="fin-desc" placeholder="Ex: Software, Google Ads..." required />
      </div>
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-categoria">Categoria</label>
        <select class="fin-form-input" id="fin-categoria">
          <option value="Ferramentas">Ferramentas</option>
          <option value="Folha de Pagamento">Folha de Pagamento</option>
          <option value="Impostos">Impostos</option>
          <option value="Marketing">Marketing</option>
          <option value="Operacional">Operacional</option>
        </select>
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-valor" id="fin-valor-label">Valor (R$)</label>
          <input class="fin-form-input" id="fin-valor" type="text" inputmode="decimal" autocomplete="off" placeholder="Ex: 1000" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-tipo-fat">Tipo</label>
          <select class="fin-form-input" id="fin-tipo-fat">
            <option value="Recorrente">Recorrente</option>
            <option value="Pontual">Pontual</option>
            <option value="Parcelado">Parcelado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-group" id="fin-parcelas-group" style="display:none;">
        <label class="fin-form-label" for="fin-parcelas">Parcelas Restantes</label>
        <input class="fin-form-input" id="fin-parcelas" type="number" min="1" step="1" placeholder="Ex: 10" />
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-venc">Vencimento</label>
          <input class="fin-form-input" id="fin-venc" type="date" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-status">Status</label>
          <select class="fin-form-input" id="fin-status">
            <option value="Pendente">Pendente</option>
            <option value="Pago">Pago</option>
            <option value="Atrasado">Atrasado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-group" id="fin-rec-pag-group" style="display:none;">
        <label class="fin-form-label" for="fin-rec-pag">Data de Pagamento</label>
        <input class="fin-form-input" id="fin-rec-pag" type="date" />
      </div>
    `;
  }

  _ligarCampoValor(document.getElementById('fin-valor'));

  // Monitora se o cliente é avulso
  const clientSelect = document.getElementById('fin-form-cliente');
  const avulsoGroup = document.getElementById('fin-nome-avulso-group');
  if (clientSelect && avulsoGroup) {
    clientSelect.addEventListener('change', () => {
      const isNowAvulso = clientSelect.value === '';
      avulsoGroup.style.display = isNowAvulso ? 'block' : 'none';
      const avulsoInput = document.getElementById('fin-nome-avulso');
      if (isNowAvulso) {
        avulsoInput.setAttribute('required', 'true');
      } else {
        avulsoInput.removeAttribute('required');
      }
    });
  }

  // Monitora alteração do Status para exibir data de recebimento/pagamento se Pago
  const statusSelect = document.getElementById('fin-status');
  const dateGroup = document.getElementById('fin-rec-pag-group');
  if (statusSelect && dateGroup) {
    statusSelect.addEventListener('change', () => {
      dateGroup.style.display = statusSelect.value === 'Pago' ? 'block' : 'none';
    });
  }

  // Monitora se o tipo de faturamento/pagamento é "Parcelado" (apenas despesas)
  const tipoFatSelect = document.getElementById('fin-tipo-fat');
  const parcelasGroup = document.getElementById('fin-parcelas-group');
  const valorLabel = document.getElementById('fin-valor-label');
  const valorInput = document.getElementById('fin-valor');
  const parcelasInput = document.getElementById('fin-parcelas');

  if (tipoFatSelect && parcelasGroup) {
    tipoFatSelect.addEventListener('change', () => {
      const isParcelado = tipoFatSelect.value === 'Parcelado';
      parcelasGroup.style.display = isParcelado ? 'block' : 'none';
      if (isParcelado) {
        parcelasInput.setAttribute('required', 'true');
        if (valorLabel) valorLabel.textContent = 'Valor da Parcela (R$)';
        if (valorInput) valorInput.placeholder = 'Ex: 100';
      } else {
        parcelasInput.removeAttribute('required');
        if (valorLabel) valorLabel.textContent = 'Valor (R$)';
        if (valorInput) valorInput.placeholder = tipo === 'receita' ? 'Ex: 1500' : 'Ex: 1000';
      }
    });
  }
}

// Modal Criar Nova Movimentação
function _abrirModalNovaMovimentacao() {
  if (document.getElementById('fin-modal-overlay')) return;

  const overlay = document.createElement('div');
  overlay.id = 'fin-modal-overlay';
  overlay.innerHTML = `
    <div id="fin-modal-card">
      <div class="fin-modal-header">
        <h3 class="fin-modal-title">Nova Movimentação</h3>
        <button class="fin-modal-close" id="fin-modal-close-btn" title="Fechar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="fin-form-group">
        <label class="fin-form-label">Tipo de Transação</label>
        <div style="display:flex; gap:16px;">
          <label style="display:flex; align-items:center; gap:6px; font-size:13px; color:#FFF; cursor:pointer;">
            <input type="radio" name="mov_tipo" value="receita" checked style="accent-color:var(--cyan);" /> Receita
          </label>
          <label style="display:flex; align-items:center; gap:6px; font-size:13px; color:#FFF; cursor:pointer;">
            <input type="radio" name="mov_tipo" value="despesa" style="accent-color:var(--cyan);" /> Despesa
          </label>
        </div>
      </div>
      
      <!-- Campos Dinâmicos -->
      <div id="fin-modal-dynamic-fields"></div>

      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:24px;">
        <button class="btn btn-ghost" id="fin-modal-cancel" style="padding:10px 20px;">Cancelar</button>
        <button class="btn btn-cyan" id="fin-modal-save" style="padding:10px 20px;">Adicionar</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  // Inicializa com campos de Receita
  _renderModalDynamicFields('receita');

  // Monitora rádio de alternância Receita/Despesa
  overlay.querySelectorAll('input[name="mov_tipo"]').forEach(rad => {
    rad.addEventListener('change', (e) => {
      _renderModalDynamicFields(e.target.value);
    });
  });

  const fechar = () => {
    overlay.style.animation = 'finFadeIn 0.2s reverse forwards';
    document.getElementById('fin-modal-card').style.animation = 'finSlideUp 0.2s reverse forwards';
    setTimeout(() => overlay.remove(), 200);
  };

  document.getElementById('fin-modal-close-btn').addEventListener('click', fechar);
  document.getElementById('fin-modal-cancel').addEventListener('click', fechar);
  overlay.addEventListener('click', e => { if (e.target === overlay) fechar(); });

  document.getElementById('fin-modal-save').addEventListener('click', async () => {
    const isReceita = overlay.querySelector('input[name="mov_tipo"]:checked').value === 'receita';
    const valor = _lerValorBR(document.getElementById('fin-valor').value);
    const desc = document.getElementById('fin-desc').value;
    const venc = document.getElementById('fin-venc').value;
    const status = document.getElementById('fin-status').value;

    let nomeAvulso = '';
    let clienteIdVal = '';
    if (isReceita) {
      clienteIdVal = document.getElementById('fin-form-cliente').value;
      if (!clienteIdVal) {
        nomeAvulso = document.getElementById('fin-nome-avulso').value;
        if (!nomeAvulso) {
          _showToast('Preencha o nome do cliente avulso!');
          return;
        }
      }
    }

    if (!desc || isNaN(valor) || !venc) {
      _showToast('Preencha todos os campos obrigatórios!');
      return;
    }

    const isParcelado = !isReceita && document.getElementById('fin-tipo-fat').value === 'Parcelado';
    const qtdParcelas = isParcelado ? (parseInt(document.getElementById('fin-parcelas').value, 10) || 1) : 1;

    if (isParcelado && qtdParcelas < 1) {
      _showToast('A quantidade de parcelas deve ser pelo menos 1!');
      return;
    }

    const saveBtn = document.getElementById('fin-modal-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';

    if (isReceita) {
      const payload = {
        cliente_id: clienteIdVal ? parseInt(clienteIdVal, 10) : null,
        receita_nome: clienteIdVal ? null : nomeAvulso,
        receita_descricao: desc,
        receita_tipo: document.getElementById('fin-tipo-fat').value,
        receita_valor: valor,
        data_vencimento: venc + 'T12:00:00.000Z',
        data_recebimento: status === 'Pago' ? (document.getElementById('fin-rec-pag').value ? document.getElementById('fin-rec-pag').value + 'T12:00:00.000Z' : new Date().toISOString()) : null,
        receita_status: status
      };

      const { error } = await FinanceiroReceitas.create(payload);
      if (error) {
        console.error(error);
        _showToast('Erro ao cadastrar receita no banco.');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Adicionar';
      } else {
        if (payload.receita_tipo === 'Recorrente') {
          const recurringPayloads = [];
          for (let m = 1; m <= 12; m++) {
            recurringPayloads.push({
              cliente_id: payload.cliente_id,
              receita_nome: payload.receita_nome,
              receita_descricao: payload.receita_descricao,
              receita_tipo: payload.receita_tipo,
              receita_valor: payload.receita_valor,
              data_vencimento: _addMonths(payload.data_vencimento, m),
              data_recebimento: null,
              receita_status: 'Pendente'
            });
          }
          const { error: recurrError } = await FinanceiroReceitas.createMany(recurringPayloads);
          if (recurrError) {
            console.error("Erro ao criar recorrências:", recurrError);
            _showToast('Receita principal criada, mas houve erro ao gerar as recorrências.');
          }
        }
        _showToast('Receita cadastrada com sucesso!');
        fechar();
        _loadData();
      }
    } else {
      const payload = {
        despesa_nome: isParcelado ? `${desc} (1/${qtdParcelas})` : desc,
        despesa_categoria: document.getElementById('fin-categoria').value,
        despesa_tipo: document.getElementById('fin-tipo-fat').value,
        despesa_valor: valor,
        data_vencimento: venc + 'T12:00:00.000Z',
        data_pagamento: status === 'Pago' ? (document.getElementById('fin-rec-pag').value ? document.getElementById('fin-rec-pag').value + 'T12:00:00.000Z' : new Date().toISOString()) : null,
        despesa_status: status
      };

      const { error } = await FinanceiroDespesas.create(payload);
      if (error) {
        console.error(error);
        _showToast('Erro ao cadastrar despesa no banco.');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Adicionar';
      } else {
        if (payload.despesa_tipo === 'Recorrente') {
          const recurringPayloads = [];
          for (let m = 1; m <= 12; m++) {
            recurringPayloads.push({
              despesa_nome: payload.despesa_nome,
              despesa_categoria: payload.despesa_categoria,
              despesa_tipo: payload.despesa_tipo,
              despesa_valor: payload.despesa_valor,
              data_vencimento: _addMonths(payload.data_vencimento, m),
              data_pagamento: null,
              despesa_status: 'Pendente'
            });
          }
          const { error: recurrError } = await FinanceiroDespesas.createMany(recurringPayloads);
          if (recurrError) {
            console.error("Erro ao criar recorrências de despesa:", recurrError);
            _showToast('Despesa principal criada, mas houve erro ao gerar as recorrências.');
          }
        } else if (payload.despesa_tipo === 'Parcelado' && qtdParcelas > 1) {
          const recurringPayloads = [];
          for (let m = 1; m < qtdParcelas; m++) {
            recurringPayloads.push({
              despesa_nome: `${desc} (${m + 1}/${qtdParcelas})`,
              despesa_categoria: payload.despesa_categoria,
              despesa_tipo: payload.despesa_tipo,
              despesa_valor: payload.despesa_valor,
              data_vencimento: _addMonths(payload.data_vencimento, m),
              data_pagamento: null,
              despesa_status: 'Pendente'
            });
          }
          const { error: recurrError } = await FinanceiroDespesas.createMany(recurringPayloads);
          if (recurrError) {
            console.error("Erro ao criar parcelas de despesa:", recurrError);
            _showToast('Primeira parcela criada, mas houve erro ao gerar as parcelas seguintes.');
          }
        }
        _showToast('Despesa cadastrada com sucesso!');
        fechar();
        _loadData();
      }
    }
  });
}

// Modal Editar Receita
function _abrirModalEdicaoReceita(r) {
  if (document.getElementById('fin-modal-overlay')) return;

  const clientsOptions = _state.clientes.map(c => `
    <option value="${c.cliente_id}" ${c.cliente_id === r.cliente_id ? 'selected' : ''}>
      ${_esc(c.cliente_nome)}
    </option>
  `).join('');

  const statusNormalizado = (r.receita_status || '').trim().toLowerCase();
  const isPago = statusNormalizado === 'pago';
  const isAvulso = !r.cliente_id;
  // Pagamento parcial: só para o que ainda está em aberto
  const aceitaParcial = !isPago && statusNormalizado !== 'cancelado';
  const vencRestante = (() => {
    const base = _toInputDate(r.data_vencimento);
    if (!base) return '';
    const d = new Date(`${base}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 15);
    return d.toISOString().slice(0, 10);
  })();

  const overlay = document.createElement('div');
  overlay.id = 'fin-modal-overlay';
  overlay.innerHTML = `
    <div id="fin-modal-card">
      <div class="fin-modal-header">
        <h3 class="fin-modal-title">Editar Receita</h3>
        <button class="fin-modal-close" id="fin-modal-close-btn" title="Fechar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-form-cliente">Cliente Associado</label>
        <select class="fin-form-input" id="fin-form-cliente">
          <option value="">-- Lançamento Avulso (Sem Vínculo) --</option>
          ${clientsOptions}
        </select>
      </div>
      <div class="fin-form-group" id="fin-nome-avulso-group" style="display: ${isAvulso ? 'block' : 'none'};">
        <label class="fin-form-label" for="fin-nome-avulso">Nome do Cliente / Identificador</label>
        <input class="fin-form-input" id="fin-nome-avulso" value="${_esc(r.receita_nome || '')}" />
      </div>
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-desc">Descrição da Receita</label>
        <input class="fin-form-input" id="fin-desc" value="${_esc(r.receita_descricao)}" required />
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-valor">Valor (R$)</label>
          <input class="fin-form-input" id="fin-valor" type="text" inputmode="decimal" autocomplete="off" value="${_valorParaCampo(r.receita_valor)}" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-tipo-fat">Tipo</label>
          <select class="fin-form-input" id="fin-tipo-fat">
            <option value="Recorrente" ${r.receita_tipo === 'Recorrente' ? 'selected' : ''}>Recorrente</option>
            <option value="Pontual" ${r.receita_tipo === 'Pontual' ? 'selected' : ''}>Pontual</option>
          </select>
        </div>
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-venc">Vencimento</label>
          <input class="fin-form-input" id="fin-venc" type="date" value="${_toInputDate(r.data_vencimento)}" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-status">Status</label>
          <select class="fin-form-input" id="fin-status">
            <option value="Pendente" ${statusNormalizado === 'pendente' ? 'selected' : ''}>Pendente</option>
            <option value="Pago" ${isPago ? 'selected' : ''}>Pago</option>
            <option value="Atrasado" ${statusNormalizado === 'atrasado' ? 'selected' : ''}>Atrasado</option>
            <option value="Cancelado" ${statusNormalizado === 'cancelado' ? 'selected' : ''}>Cancelado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-group" id="fin-rec-pag-group" style="display: ${isPago ? 'block' : 'none'};">
        <label class="fin-form-label" for="fin-rec-pag">Data de Recebimento</label>
        <input class="fin-form-input" id="fin-rec-pag" type="date" value="${_toInputDate(r.data_recebimento)}" />
      </div>
      ${aceitaParcial ? `
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-pago">Valor pago (R$)</label>
          <input class="fin-form-input" id="fin-pago" type="text" inputmode="decimal" autocomplete="off" placeholder="Se pagou só uma parte" />
        </div>
        <div class="fin-form-group" id="fin-restante-group" style="display: none;">
          <label class="fin-form-label" for="fin-restante-venc">Vencimento do restante</label>
          <input class="fin-form-input" id="fin-restante-venc" type="date" value="${vencRestante}" />
        </div>
      </div>
      <p class="fin-valor-lido" id="fin-pago-info" aria-live="polite"></p>` : ''}

      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:24px;">
        <button class="btn btn-ghost" id="fin-modal-delete" style="background:#EF4444; border-color:#EF4444; color:#FFF; padding:10px 16px;">Excluir</button>
        <div style="display:flex; gap:10px;">
          <button class="btn btn-ghost" id="fin-modal-cancel" style="padding:10px 20px;">Cancelar</button>
          <button class="btn btn-cyan" id="fin-modal-save" style="padding:10px 20px;">Salvar</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  _ligarCampoValor(document.getElementById('fin-valor'));

  const clientSelect = document.getElementById('fin-form-cliente');
  const avulsoGroup = document.getElementById('fin-nome-avulso-group');
  clientSelect.addEventListener('change', () => {
    const isNowAvulso = clientSelect.value === '';
    avulsoGroup.style.display = isNowAvulso ? 'block' : 'none';
  });

  const statusSelect = document.getElementById('fin-status');
  const dateGroup = document.getElementById('fin-rec-pag-group');
  statusSelect.addEventListener('change', () => {
    dateGroup.style.display = statusSelect.value === 'Pago' ? 'block' : 'none';
  });

  // Valor pago: o que faltar vira um novo lançamento em aberto
  const campoPago = document.getElementById('fin-pago');
  const lerPagamento = () => {
    const texto = campoPago?.value.trim() || '';
    if (!texto) return { vazio: true };
    const pago = _lerValorBR(texto);
    const total = _lerValorBR(document.getElementById('fin-valor').value);
    if (!(pago > 0)) return { erro: 'Digite o valor pago, por exemplo 1.400,00.' };
    if (isNaN(total)) return { erro: 'Confira o valor da receita.' };
    if (pago > total) return { erro: 'O valor pago é maior que o valor da receita.' };
    return { pago, restante: Math.round((total - pago) * 100) / 100 };
  };
  const mostrarPagamento = () => {
    if (!campoPago) return;
    const p = lerPagamento();
    const info = document.getElementById('fin-pago-info');
    document.getElementById('fin-restante-group').style.display = p.restante > 0 ? 'block' : 'none';
    info.classList.toggle('invalido', !!p.erro);
    info.textContent = p.vazio ? ''
      : p.erro || (p.restante > 0
        ? `Recebido ${_fmtBRL(p.pago)}. Fica em aberto ${_fmtBRL(p.restante)}, num novo lançamento.`
        : 'Recebido o valor inteiro.');
    if (!p.vazio && !p.erro && statusSelect.value !== 'Pago') {
      statusSelect.value = 'Pago';
      statusSelect.dispatchEvent(new Event('change'));
    }
  };
  campoPago?.addEventListener('input', mostrarPagamento);
  document.getElementById('fin-valor').addEventListener('input', mostrarPagamento);

  const fechar = () => {
    overlay.style.animation = 'finFadeIn 0.2s reverse forwards';
    document.getElementById('fin-modal-card').style.animation = 'finSlideUp 0.2s reverse forwards';
    setTimeout(() => overlay.remove(), 200);
  };

  document.getElementById('fin-modal-close-btn').addEventListener('click', fechar);
  document.getElementById('fin-modal-cancel').addEventListener('click', fechar);
  overlay.addEventListener('click', e => { if (e.target === overlay) fechar(); });

  // Excluir
  document.getElementById('fin-modal-delete').addEventListener('click', async () => {
    const deleteBtn = document.getElementById('fin-modal-delete');
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Excluindo...';

    const { error, cancelado } = await _fluxoExcluirReceita(r);
    if (cancelado) {
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Excluir';
      return;
    }
    if (error) {
      console.error(error);
      _showToast('Erro ao excluir do banco.');
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Excluir';
    } else {
      _showToast('Receita excluída!');
      fechar();
      _loadData();
    }
  });

  // Salvar
  document.getElementById('fin-modal-save').addEventListener('click', async () => {
    const valor = _lerValorBR(document.getElementById('fin-valor').value);
    const desc = document.getElementById('fin-desc').value;
    const venc = document.getElementById('fin-venc').value;
    const status = document.getElementById('fin-status').value;

    const clienteIdVal = document.getElementById('fin-form-cliente').value;
    let nomeAvulso = '';
    if (!clienteIdVal) {
      nomeAvulso = document.getElementById('fin-nome-avulso').value;
      if (!nomeAvulso) {
        _showToast('Preencha o nome do cliente avulso!');
        return;
      }
    }

    if (!desc || isNaN(valor) || !venc) {
      _showToast('Preencha todos os campos!');
      return;
    }

    const pagamento = lerPagamento();
    if (pagamento.erro) {
      _showToast(pagamento.erro);
      return;
    }
    const vencRest = document.getElementById('fin-restante-venc')?.value;
    if (pagamento.restante > 0 && !vencRest) {
      _showToast('Escolha o vencimento do restante.');
      return;
    }

    const saveBtn = document.getElementById('fin-modal-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';

    const payload = {
      cliente_id: clienteIdVal ? parseInt(clienteIdVal, 10) : null,
      receita_nome: clienteIdVal ? null : nomeAvulso,
      receita_descricao: desc,
      receita_tipo: document.getElementById('fin-tipo-fat').value,
      receita_valor: valor,
      data_vencimento: venc + 'T12:00:00.000Z',
      data_recebimento: status === 'Pago' ? (document.getElementById('fin-rec-pag').value ? document.getElementById('fin-rec-pag').value + 'T12:00:00.000Z' : new Date().toISOString()) : null,
      receita_status: status
    };

    // Pagamento parcial: esta receita fica com o valor pago e o restante vira outra, em aberto
    let restante = null;
    if (!pagamento.vazio) {
      payload.receita_valor = pagamento.pago;
      payload.receita_status = 'Pago';
      // Sem data informada, vale o dia de hoje em Brasília
      payload.data_recebimento = document.getElementById('fin-rec-pag').value ? payload.data_recebimento : `${_hojeIso()}T12:00:00.000Z`;
      if (pagamento.restante > 0) {
        const { data, error: errRest } = await FinanceiroReceitas.create({
          ...payload,
          receita_descricao: `${desc} (restante)`,
          receita_valor: pagamento.restante,
          data_vencimento: vencRest + 'T12:00:00.000Z',
          data_recebimento: null,
          receita_status: 'Pendente',
        });
        if (errRest) {
          console.error(errRest);
          _showToast('Erro ao lançar o restante. Nada foi alterado.');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Salvar';
          return;
        }
        restante = data;
      }
    }

    const { error } = await FinanceiroReceitas.update(r.receita_id, payload);
    if (error) {
      console.error(error);
      // Não deixa o restante solto se a receita original não foi atualizada
      if (restante) await FinanceiroReceitas.delete(restante.receita_id);
      _showToast('Erro ao atualizar receita.');
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar';
    } else {
      _showToast(restante ? `Pagamento registrado. Ficou em aberto ${_fmtBRL(restante.receita_valor)}.` : 'Receita atualizada!');
      fechar();
      _loadData();
    }
  });
}

// Modal Editar Despesa
function _abrirModalEdicaoDespesa(d) {
  if (document.getElementById('fin-modal-overlay')) return;

  const statusNormalizado = (d.despesa_status || '').trim().toLowerCase();
  const isPago = statusNormalizado === 'pago';

  const overlay = document.createElement('div');
  overlay.id = 'fin-modal-overlay';
  overlay.innerHTML = `
    <div id="fin-modal-card">
      <div class="fin-modal-header">
        <h3 class="fin-modal-title">Editar Despesa</h3>
        <button class="fin-modal-close" id="fin-modal-close-btn" title="Fechar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-desc">Fornecedor / Despesa</label>
        <input class="fin-form-input" id="fin-desc" value="${_esc(d.despesa_nome)}" required />
      </div>
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-categoria">Categoria</label>
        <select class="fin-form-input" id="fin-categoria">
          <option value="Ferramentas" ${d.despesa_categoria === 'Ferramentas' ? 'selected' : ''}>Ferramentas</option>
          <option value="Folha de Pagamento" ${d.despesa_categoria === 'Folha de Pagamento' ? 'selected' : ''}>Folha de Pagamento</option>
          <option value="Impostos" ${d.despesa_categoria === 'Impostos' ? 'selected' : ''}>Impostos</option>
          <option value="Marketing" ${d.despesa_categoria === 'Marketing' ? 'selected' : ''}>Marketing</option>
          <option value="Operacional" ${d.despesa_categoria === 'Operacional' ? 'selected' : ''}>Operacional</option>
        </select>
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-valor">Valor (R$)</label>
          <input class="fin-form-input" id="fin-valor" type="text" inputmode="decimal" autocomplete="off" value="${_valorParaCampo(d.despesa_valor)}" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-tipo-fat">Tipo</label>
          <select class="fin-form-input" id="fin-tipo-fat">
            <option value="Recorrente" ${d.despesa_tipo === 'Recorrente' ? 'selected' : ''}>Recorrente</option>
            <option value="Pontual" ${d.despesa_tipo === 'Pontual' ? 'selected' : ''}>Pontual</option>
            <option value="Parcelado" ${d.despesa_tipo === 'Parcelado' ? 'selected' : ''}>Parcelado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-row">
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-venc">Vencimento</label>
          <input class="fin-form-input" id="fin-venc" type="date" value="${_toInputDate(d.data_vencimento)}" required />
        </div>
        <div class="fin-form-group">
          <label class="fin-form-label" for="fin-status">Status</label>
          <select class="fin-form-input" id="fin-status">
            <option value="Pendente" ${statusNormalizado === 'pendente' ? 'selected' : ''}>Pendente</option>
            <option value="Pago" ${isPago ? 'selected' : ''}>Pago</option>
            <option value="Atrasado" ${statusNormalizado === 'atrasado' ? 'selected' : ''}>Atrasado</option>
          </select>
        </div>
      </div>
      <div class="fin-form-group" id="fin-rec-pag-group" style="display: ${isPago ? 'block' : 'none'};">
        <label class="fin-form-label" for="fin-rec-pag">Data de Pagamento</label>
        <input class="fin-form-input" id="fin-rec-pag" type="date" value="${_toInputDate(d.data_pagamento)}" />
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:24px;">
        <button class="btn btn-ghost" id="fin-modal-delete" style="background:#EF4444; border-color:#EF4444; color:#FFF; padding:10px 16px;">Excluir</button>
        <div style="display:flex; gap:10px;">
          <button class="btn btn-ghost" id="fin-modal-cancel" style="padding:10px 20px;">Cancelar</button>
          <button class="btn btn-cyan" id="fin-modal-save" style="padding:10px 20px;">Salvar</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  _ligarCampoValor(document.getElementById('fin-valor'));

  const statusSelect = document.getElementById('fin-status');
  const dateGroup = document.getElementById('fin-rec-pag-group');
  statusSelect.addEventListener('change', () => {
    dateGroup.style.display = statusSelect.value === 'Pago' ? 'block' : 'none';
  });

  const fechar = () => {
    overlay.style.animation = 'finFadeIn 0.2s reverse forwards';
    document.getElementById('fin-modal-card').style.animation = 'finSlideUp 0.2s reverse forwards';
    setTimeout(() => overlay.remove(), 200);
  };

  document.getElementById('fin-modal-close-btn').addEventListener('click', fechar);
  document.getElementById('fin-modal-cancel').addEventListener('click', fechar);
  overlay.addEventListener('click', e => { if (e.target === overlay) fechar(); });

  // Excluir
  document.getElementById('fin-modal-delete').addEventListener('click', async () => {
    if (!confirm('Deseja realmente excluir esta despesa?')) return;
    const deleteBtn = document.getElementById('fin-modal-delete');
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Excluindo...';

    const { error } = await FinanceiroDespesas.delete(d.despesa_id);
    if (error) {
      console.error(error);
      _showToast('Erro ao excluir despesa.');
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Excluir';
    } else {
      _showToast('Despesa excluída!');
      fechar();
      _loadData();
    }
  });

  // Salvar
  document.getElementById('fin-modal-save').addEventListener('click', async () => {
    const valor = _lerValorBR(document.getElementById('fin-valor').value);
    const desc = document.getElementById('fin-desc').value;
    const venc = document.getElementById('fin-venc').value;
    const status = document.getElementById('fin-status').value;

    if (!desc || isNaN(valor) || !venc) {
      _showToast('Preencha todos os campos!');
      return;
    }

    const saveBtn = document.getElementById('fin-modal-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';

    const payload = {
      despesa_nome: desc,
      despesa_categoria: document.getElementById('fin-categoria').value,
      despesa_tipo: document.getElementById('fin-tipo-fat').value,
      despesa_valor: valor,
      data_vencimento: venc + 'T12:00:00.000Z',
      data_pagamento: status === 'Pago' ? (document.getElementById('fin-rec-pag').value ? document.getElementById('fin-rec-pag').value + 'T12:00:00.000Z' : new Date().toISOString()) : null,
      despesa_status: status
    };

    const { error } = await FinanceiroDespesas.update(d.despesa_id, payload);
    if (error) {
      console.error(error);
      _showToast('Erro ao atualizar despesa.');
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar';
    } else {
      _showToast('Despesa atualizada!');
      fechar();
      _loadData();
    }
  });
}


/** Primeiro mês do controle financeiro no painel (o histórico anterior foi limpo) */
const _INICIO_CONTROLE = '2026-12';

// Sincroniza mensalidades recorrentes de todos os clientes ativos para o período informado
// incluirExcluidas: true = também recria as mensalidades que o usuário excluiu naquele mês
async function _sincronizarMensalidadesPeriodo(periodStr, silencioso = false, incluirExcluidas = false) {
  try {
    const monthMap = {
      "Janeiro": 0, "Fevereiro": 1, "Março": 2, "Abril": 3, "Maio": 4, "Junho": 5,
      "Julho": 6, "Agosto": 7, "Setembro": 8, "Outubro": 9, "Novembro": 10, "Dezembro": 11
    };
    const parts = (periodStr || '').split(' ');
    if (parts.length < 2) return 0;
    const targetMonthName = parts[0];
    const targetYear = parseInt(parts[1], 10);
    const targetMonthIdx = monthMap[targetMonthName];
    if (targetMonthIdx === undefined || isNaN(targetYear)) return 0;

    // Clientes ativos sem churn
    const clientesAtivos = (_state.clientes || []).filter(c => c.cliente_status === 'Ativado' && !c.cliente_churn);
    if (clientesAtivos.length === 0) return 0;

    // Data de vencimento padrão para o período (dia 10)
    const dataVenc = _getDefaultDueDateForPeriod(periodStr);

    // Mapeamento de mensalidades já geradas para o cliente no período alvo.
    // Verifica especificamente receita_descricao = 'Mensalidade' (não qualquer
    // receita do cliente no mês) para não pular a geração quando o cliente já
    // tem outro lançamento no mês, como um upsell vindo do negócio Ganho.
    const jaCadastrados = new Set();
    (_state.receitas || []).forEach(r => {
      if (!r.cliente_id || !r.data_vencimento || r.receita_descricao !== 'Mensalidade') return;
      const d = new Date(r.data_vencimento);
      if (d.getUTCFullYear() === targetYear && d.getUTCMonth() === targetMonthIdx) {
        jaCadastrados.add(Number(r.cliente_id));
      }
    });

    // Mapeamento das últimas mensalidades para fallback caso cliente_mensalidade seja null/0
    const ultimaMensalidadeMap = {};
    (_state.receitas || []).forEach(r => {
      if (r.cliente_id && Number(r.receita_valor || 0) > 0) {
        if (!ultimaMensalidadeMap[r.cliente_id]) {
          ultimaMensalidadeMap[r.cliente_id] = Number(r.receita_valor);
        }
      }
    });

    const periodoKey = `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}`;
    // O controle financeiro começa em dezembro de 2026: meses anteriores não ganham mensalidade automática
    if (periodoKey < _INICIO_CONTROLE) return 0;

    // O botão manual "Sincronizar" libera o mês: mensalidades excluídas voltam a ser geradas
    if (incluirExcluidas) {
      const { error: libErr } = await FinanceiroMensalidadesIgnoradas.removePeriodo(periodoKey);
      if (libErr) throw libErr;
      [..._state.ignoradas].filter(k => k.endsWith(`|${periodoKey}`)).forEach(k => _state.ignoradas.delete(k));
    }

    const novosLancamentos = [];
    clientesAtivos.forEach(c => {
      if (jaCadastrados.has(Number(c.cliente_id))) return;
      if (_state.ignoradas.has(`${c.cliente_id}|${periodoKey}`)) return;   // excluída de propósito
      // Não cobra meses anteriores ao cadastro do cliente
      if (c.criado_em && periodoKey < new Date(c.criado_em).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7)) return;

      const valor = Number(c.cliente_mensalidade || ultimaMensalidadeMap[c.cliente_id] || 0);

      novosLancamentos.push({
        cliente_id: c.cliente_id,
        receita_nome: c.cliente_nome,
        receita_descricao: 'Mensalidade',
        receita_tipo: 'Recorrente',
        receita_valor: valor,
        data_vencimento: dataVenc,
        data_recebimento: null,
        receita_status: 'Pendente'
      });
    });

    if (novosLancamentos.length === 0) {
      if (!silencioso) _showToast('Todas as mensalidades deste mês já estão sincronizadas!');
      return 0;
    }

    const { data: inseridos, error: insErr } = await FinanceiroReceitas.createMany(novosLancamentos);
    if (insErr) throw insErr;

    // Recarrega lista de receitas do banco para manter sincronizado
    const { data: recsAtualizadas } = await FinanceiroReceitas.getAll();
    if (recsAtualizadas) {
      _state.receitas = recsAtualizadas;
    }

    _showToast(`✨ ${novosLancamentos.length} mensalidade${novosLancamentos.length > 1 ? 's' : ''} gerada${novosLancamentos.length > 1 ? 's' : ''} para ${periodStr}!`);
    return novosLancamentos.length;
  } catch (err) {
    console.error('[Financeiro] Erro ao sincronizar mensalidades:', err);
    if (!silencioso) _showToast('Erro ao sincronizar mensalidades.');
    return 0;
  }
}

// Carregamento de dados dinâmico e atualização da UI
async function _loadData() {
  const { data: recs, error: errRec } = await FinanceiroReceitas.getAll();
  const { data: desps, error: errDes } = await FinanceiroDespesas.getAll();
  const { data: clis, error: errCli } = await Clientes.getAll();
  const { data: ignoradas, error: errIgn } = await FinanceiroMensalidadesIgnoradas.getAll();
  const { data: caixa, error: errCaixa } = await FinanceiroCaixaInicial.get();
  const { data: ajustes, error: errAjustes } = await FinanceiroDemonstrativoAjustes.getAll();

  if (errRec || errDes || errCli) {
    console.error("Erro no Supabase:", { errRec, errDes, errCli });
    _showToast("Erro ao carregar dados do Supabase.");
  }
  if (errCaixa) console.error('[Financeiro] Erro ao carregar saldo inicial:', errCaixa);
  _state.caixa = caixa || null;
  if (errAjustes) console.error('[Financeiro] Erro ao carregar ajustes do demonstrativo:', errAjustes);
  _state.ajustes = ajustes || [];
  _state.erroCarga = !!(errRec || errDes);
  if (errIgn) console.error('[Financeiro] Erro ao carregar mensalidades excluídas:', errIgn);
  _state.ignoradas = new Set((ignoradas || []).map(i => `${i.cliente_id}|${i.periodo}`));

  _state.receitas = recs || [];
  _state.despesas = desps || [];
  _state.clientes = clis || [];

  // Sincroniza automaticamente as mensalidades dos clientes ativos para o mês selecionado
  await _sincronizarMensalidadesPeriodo(_state.selectedPeriod, true);

  _renderAll();
}

// ── Visão geral, Receber e Pagar ────────────────────────────────────
const _TIPOS = {
  receita: {
    nomePlural: 'receitas', feito: 'Recebido', feitos: 'Recebidos', dataFeito: 'Data do recebimento', valorFeito: 'Valor recebido',
    lista: () => _state.receitas, api: FinanceiroReceitas,
    campos: { id: 'receita_id', valor: 'receita_valor', status: 'receita_status', tipo: 'receita_tipo', baixa: 'data_recebimento' },
  },
  despesa: {
    nomePlural: 'despesas', feito: 'Pago', feitos: 'Pagos', dataFeito: 'Data do pagamento', valorFeito: 'Valor pago',
    lista: () => _state.despesas, api: FinanceiroDespesas,
    campos: { id: 'despesa_id', valor: 'despesa_valor', status: 'despesa_status', tipo: 'despesa_tipo', baixa: 'data_pagamento' },
  },
};

/** Data de hoje em Brasília ('YYYY-MM-DD') */
function _hojeIso() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

function _diasEntre(de, ate) {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400000);
}

function _plural(n, um, varios) {
  return `${n} ${n === 1 ? um : varios}`;
}

function _somar(itens) {
  return itens.reduce((acc, i) => acc + i.valor, 0);
}

/** Mês selecionado no filtro ('YYYY-MM') */
function _mesSelecionado() {
  return _getDefaultDueDateForPeriod(_state.selectedPeriod).slice(0, 7);
}

/**
 * Lançamentos num formato comum a receitas e despesas. A situação sai das datas:
 * o que passou do vencimento sem baixa está atrasado, mesmo com status "Pendente".
 */
function _lancamentos(tipo) {
  const { campos, lista } = _TIPOS[tipo];
  const hoje = _hojeIso();
  const nomes = new Map(_state.clientes.map(c => [Number(c.cliente_id), c.cliente_nome]));
  const churns = new Map(_state.clientes
    .filter(c => c.cliente_churn && c.data_churn)
    .map(c => [Number(c.cliente_id), _toInputDate(c.data_churn)]));
  const mesAtual = hoje.slice(0, 7);

  return lista().map(o => {
    const status = (o[campos.status] || '').trim().toLowerCase();
    const venc = _toInputDate(o.data_vencimento);
    const churn = (tipo === 'receita' && churns.get(Number(o.cliente_id))) || '';
    const churnMes = churn.slice(0, 7);
    const situacao = status === 'pago' ? 'pago'
      : status === 'cancelado' ? 'cancelado'
      // Cobrança de mês depois do churn: o cliente já tinha saído, não é dívida
      : churnMes && venc.slice(0, 7) > churnMes ? 'depoisChurn'
      : venc && venc < hoje ? 'atrasado' : 'aberto';
    return {
      tipo,
      id: Number(o[campos.id]),
      nome: tipo === 'receita'
        ? ((o.cliente_id && nomes.get(Number(o.cliente_id))) || o.receita_nome || 'Lançamento Avulso')
        : (o.despesa_nome || 'Despesa'),
      grupo: o.cliente_id ? `c${o.cliente_id}` : `n${o.receita_nome || ''}`,
      desc: (tipo === 'receita' ? o.receita_descricao : o.despesa_categoria) || '',
      recorrencia: o[campos.tipo] || '',
      valor: Number(o[campos.valor]) || 0,
      venc,
      // Lançamento marcado como pago sem data usa o vencimento
      baixa: status === 'pago' ? (_toInputDate(o[campos.baixa]) || venc) : '',
      situacao,
      churn,
      // Churn sem baixa: o cliente tem até o fim do mês do churn; depois disso vai para Inadimplentes
      inadimplente: situacao === 'atrasado' && !!churnMes && mesAtual > churnMes,
    };
  });
}

/** Fora de todas as contas: cancelado ou cobrado depois do churn */
function _foraDasContas(l) {
  return l.situacao === 'cancelado' || l.situacao === 'depoisChurn';
}

/** Vai para a aba Inadimplentes, e não para Receber */
function _naAbaInadimplentes(l) {
  return l.inadimplente || l.situacao === 'depoisChurn';
}

/** Antes da data de início do caixa os lançamentos não contam como atraso */
function _contaNoControle(l) {
  return !_state.caixa || l.venc >= _state.caixa.data_inicio;
}

/** Itens da aba: os do mês selecionado e os atrasados de meses anteriores */
function _itensDaAba(tipo) {
  const mes = _mesSelecionado();
  return _lancamentos(tipo).filter(l => !_naAbaInadimplentes(l)).filter(l =>
    l.venc.startsWith(mes) || (l.situacao === 'atrasado' && l.venc < mes && _contaNoControle(l)));
}

function _itensVisiveis(tipo) {
  const { filtro, busca } = _state.abas[tipo];
  const termo = busca.trim().toLowerCase();
  const ordem = { atrasado: 0, aberto: 1, pago: 2, cancelado: 3 };
  return _itensDaAba(tipo)
    .filter(l => filtro === 'todos' || l.situacao === filtro)
    .filter(l => !termo || `${l.nome} ${l.desc}`.toLowerCase().includes(termo))
    .sort((a, b) => ordem[a.situacao] - ordem[b.situacao]
      || a.venc.localeCompare(b.venc) || a.nome.localeCompare(b.nome, 'pt-BR'));
}

function _textoSituacao(l) {
  if (l.situacao === 'pago') return `<span class="fin-sit-pago">${_TIPOS[l.tipo].feito} em ${_formatISODate(l.baixa)}</span>`;
  if (l.situacao === 'cancelado') return '<span class="fin-sit-neutra">Cancelado</span>';
  if (l.situacao === 'depoisChurn') return '<span class="fin-sit-neutra">Gerada depois do churn, confira</span>';
  const dias = _diasEntre(_hojeIso(), l.venc);
  if (l.situacao === 'atrasado') return `<span class="fin-sit-atrasado">Atrasado há ${_plural(-dias, 'dia', 'dias')}</span>`;
  if (dias === 0) return '<span class="fin-sit-aberto">Vence hoje</span>';
  if (dias === 1) return '<span class="fin-sit-aberto">Vence amanhã</span>';
  return `<span class="${dias <= 7 ? 'fin-sit-aberto' : 'fin-sit-neutra'}">Vence em ${dias} dias</span>`;
}

function _botaoBaixa(tipo, ids) {
  return `<button class="btn btn-ghost fin-btn-baixa" data-fin="baixa" data-type="${tipo}" data-ids="${ids.join(',')}">Dar baixa</button>`;
}

function _linhaResumo({ nome, detalhe, valor, classeValor = '', tipo, ids }) {
  return `
    <div class="fin-resumo-linha">
      <div class="fin-resumo-nome"><strong>${_esc(nome)}</strong><span>${detalhe}</span></div>
      <div class="fin-resumo-valor ${classeValor}">${valor}</div>
      ${_botaoBaixa(tipo, ids)}
    </div>`;
}

/** Caixa: saldo inicial + tudo que entrou − tudo que saiu desde a data de início */
function _htmlCaixa(receitas, despesas, mes, hoje) {
  if (!_state.caixa) {
    return `<div class="fin-kpi-valor fin-sit-neutra">Não definido</div>
      <div class="fin-kpi-detalhe">Informe o saldo da conta e a data de início para ver o caixa</div>`;
  }
  const inicio = _state.caixa.data_inicio;
  if (inicio > hoje) {
    return `<div class="fin-kpi-valor">${_fmtBRL(_state.caixa.saldo_inicial)}</div>
      <div class="fin-kpi-detalhe">A contagem começa em ${_formatISODate(inicio)}</div>`;
  }
  const realizado = l => l.situacao === 'pago' && l.baixa >= inicio;
  const caixa = Number(_state.caixa.saldo_inicial) + _somar(receitas.filter(realizado)) - _somar(despesas.filter(realizado));

  let detalhe = `Conta desde ${_formatISODate(inicio)}`;
  if (mes === hoje.slice(0, 7)) {
    const ateFimDoMes = l => l.venc.slice(0, 7) <= mes && _contaNoControle(l);
    const aReceber = _somar(receitas.filter(l => l.situacao === 'aberto' && ateFimDoMes(l)));
    const aPagar = _somar(despesas.filter(l => ['aberto', 'atrasado'].includes(l.situacao) && ateFimDoMes(l)));
    detalhe = `Fim do mês: <strong>${_fmtBRL(caixa + aReceber - aPagar)}</strong>, sem contar os atrasados`;
  }
  return `<div class="fin-kpi-valor ${caixa < 0 ? 'fin-sit-atrasado' : 'fin-kpi-caixa'}">${_fmtBRL(caixa)}</div>
    <div class="fin-kpi-detalhe">${detalhe}</div>`;
}

/**
 * Números de cada mês, pela data de vencimento, do primeiro com receita até o mês atual
 * (no máximo os 12 últimos). Meses futuros ficam de fora: as mensalidades deles ainda
 * não foram geradas, então só teriam despesas. O que foi corrigido à mão vale no lugar do
 * cálculo, nas duas visões; "auto" guarda os números calculados.
 */
function _dadosDemonstrativo(receitas, despesas, hoje, visao) {
  const conta = l => !_foraDasContas(l) && (visao === 'previsto' || l.situacao === 'pago');
  const doMes = mes => l => l.venc.startsWith(mes);
  const mesAtual = hoje.slice(0, 7);
  const primeiro = receitas.filter(l => l.venc && !_foraDasContas(l)).map(l => l.venc.slice(0, 7)).sort()[0];
  if (!primeiro || primeiro > mesAtual) return [];

  const meses = [];
  for (let mes = primeiro; mes <= mesAtual;) {
    meses.push(mes);
    const [ano, m] = mes.split('-').map(Number);
    mes = m === 12 ? `${ano + 1}-01` : `${ano}-${String(m + 1).padStart(2, '0')}`;
  }

  return meses.map(mes => {
    const recMes = receitas.filter(doMes(mes));
    const vencidas = recMes.filter(l => !_foraDasContas(l) && l.venc < hoje && _contaNoControle(l));
    const auto = {
      entradas: _somar(recMes.filter(conta)),
      saidas: _somar(despesas.filter(doMes(mes)).filter(conta)),
      vencido: _somar(vencidas),
      atrasado: _somar(vencidas.filter(l => l.situacao === 'atrasado')),
    };
    const ajuste = _state.ajustes.find(a => a.mes === mes) || {};
    const d = { mes, ...auto, auto, ajuste };
    if (ajuste.entradas != null) d.entradas = Number(ajuste.entradas);
    if (ajuste.saidas != null) d.saidas = Number(ajuste.saidas);
    if (ajuste.inadimplencia != null) {
      // Sem nada vencido no mês, o percentual corrigido incide sobre as entradas
      d.vencido = auto.vencido || d.entradas;
      d.atrasado = d.vencido * Number(ajuste.inadimplencia) / 100;
    }
    return d;
  }).map((d, i, todos) => ({ ...d, anterior: i ? todos[i - 1].entradas : 0 })).slice(-12);
}

function _nomeMes(mes) {
  return new Date(`${mes}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function _htmlDemonstrativo(receitas, despesas, hoje) {
  const visao = _state.demonstrativo;
  const dados = _dadosDemonstrativo(receitas, despesas, hoje, visao);
  if (!dados.length) return '';

  const pct = (parte, total, sinal = false) => {
    if (!(total > 0)) return '<span class="fin-sit-neutra">-</span>';
    const v = Math.round(parte / total * 1000) / 10;
    return `${sinal && v > 0 ? '+' : ''}${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  };
  const cor = v => v < 0 ? 'fin-sit-atrasado' : v > 0 ? 'fin-sit-pago' : '';
  const linha = (nome, d, finais) => {
    const resultado = d.entradas - d.saidas;
    return `
      <tr>
        <th scope="row">${nome}</th>
        <td>${_fmtBRL(d.entradas)}</td>
        <td>${_fmtBRL(d.saidas)}</td>
        <td class="${cor(resultado)}">${_fmtBRL(resultado)}</td>
        <td class="${d.entradas > 0 ? cor(resultado) : ''}">${pct(resultado, d.entradas)}</td>
        <td class="${d.atrasado > 0 ? 'fin-sit-atrasado' : ''}">${d.ajuste?.inadimplencia != null ? pct(Number(d.ajuste.inadimplencia), 100) : pct(d.atrasado, d.vencido)}</td>
        ${finais}
      </tr>`;
  };
  const linhas = dados.map(d => {
    const notas = [
      d.mes === hoje.slice(0, 7) && 'em andamento',
      ['entradas', 'saidas', 'inadimplencia'].some(k => d.ajuste[k] != null) && 'corrigido à mão',
    ].filter(Boolean).join(', ');
    const variacao = d.entradas - d.anterior;
    return linha(_nomeMes(d.mes) + (notas ? `<span>${notas}</span>` : ''), d, `
        <td class="${d.anterior > 0 ? cor(variacao) : ''}">${pct(variacao, d.anterior, true)}</td>
        <td><button class="fin-link" data-fin="ajustar-mes" data-mes="${d.mes}" aria-label="Editar ${_nomeMes(d.mes)}">Editar</button></td>`);
  }).join('');
  const total = dados.reduce((t, d) => {
    for (const k of ['entradas', 'saidas', 'vencido', 'atrasado']) t[k] += d[k];
    return t;
  }, { entradas: 0, saidas: 0, vencido: 0, atrasado: 0 });

  const botao = (chave, rotulo) => `<button class="fin-chip" data-fin="demonstrativo" data-visao="${chave}" aria-pressed="${visao === chave}">${rotulo}</button>`;
  return `
    <section class="fin-resumo fin-demo">
      <div class="fin-resumo-cab">
        <h2>Demonstrativo mensal</h2>
        <div class="fin-chips">${botao('previsto', 'Previsto')}${botao('realizado', 'Realizado')}</div>
      </div>
      <p class="fin-kpi-detalhe">${visao === 'previsto'
        ? 'Tudo que foi lançado em cada mês, pago ou não.'
        : 'Só o que já recebeu baixa, no mês do vencimento.'}</p>
      <div class="fin-demo-rolagem">
        <table>
          <thead><tr><th scope="col">Mês</th><th scope="col">Entradas</th><th scope="col">Saídas</th><th scope="col">Resultado</th>
            <th scope="col">Margem líquida</th><th scope="col">Inadimplência</th><th scope="col">Crescimento</th><td></td></tr></thead>
          <tbody>${linhas}</tbody>
          <tfoot>${linha('Total', total, '<td></td><td></td>')}</tfoot>
        </table>
      </div>
    </section>`;
}

function _renderGeral() {
  const el = document.getElementById('panel-geral');
  if (!el) return;
  if (_state.erroCarga) {
    el.innerHTML = '<div class="fin-empty-state">Não foi possível carregar o Financeiro. Atualize a página para tentar de novo.</div>';
    return;
  }

  const hoje = _hojeIso();
  const mes = _mesSelecionado();
  const doMes = l => l.venc.startsWith(mes) && !_foraDasContas(l);
  const pago = l => l.situacao === 'pago';
  const pct = (parte, total) => total > 0 ? Math.round(parte / total * 100) : 0;

  const receitas = _lancamentos('receita');
  const despesas = _lancamentos('despesa');
  const recPrevisto = _somar(receitas.filter(doMes));
  const recFeito = _somar(receitas.filter(l => doMes(l) && pago(l)));
  const desPrevisto = _somar(despesas.filter(doMes));
  const desFeito = _somar(despesas.filter(l => doMes(l) && pago(l)));

  // Atrasos de clientes
  const atrasadas = receitas.filter(l => l.situacao === 'atrasado' && !l.inadimplente && l.valor > 0 && _contaNoControle(l));
  const deChurn = _somar(receitas.filter(l => l.inadimplente));
  const anteriores = _somar(atrasadas.filter(l => l.venc.slice(0, 7) < mes));
  const vencidoMes = _somar(receitas.filter(l => doMes(l) && l.venc < hoje && _contaNoControle(l)));
  const inadimplencia = pct(_somar(atrasadas.filter(doMes)), vencidoMes);

  const grupos = new Map();
  atrasadas.forEach(l => {
    const g = grupos.get(l.grupo) || { nome: l.nome, itens: [] };
    g.itens.push(l);
    grupos.set(l.grupo, g);
  });
  const devedores = [...grupos.values()]
    .map(g => ({ ...g, valor: _somar(g.itens), dias: Math.max(...g.itens.map(l => _diasEntre(l.venc, hoje))) }))
    .sort((a, b) => b.dias - a.dias || b.valor - a.valor);

  // Próximos 7 dias, com as contas a pagar já vencidas no topo
  const proximos = [...receitas, ...despesas]
    .filter(l => l.situacao === 'aberto' && l.venc && _diasEntre(hoje, l.venc) <= 7)
    .sort((a, b) => a.venc.localeCompare(b.venc) || a.nome.localeCompare(b.nome, 'pt-BR'));
  const linhasVencidas = despesas
    .filter(l => l.situacao === 'atrasado' && _contaNoControle(l))
    .sort((a, b) => a.venc.localeCompare(b.venc))
    .map(l => _linhaResumo({
      nome: l.nome, detalhe: `<span class="fin-sit-atrasado">Conta vencida em ${_formatISODate(l.venc)}</span>`,
      valor: `- ${_fmtBRL(l.valor)}`, tipo: 'despesa', ids: [l.id],
    })).join('');

  let ultimoDia = '';
  const linhasProximos = proximos.map(l => {
    const dia = l.venc === ultimoDia ? '' : `<div class="fin-resumo-dia">${new Date(`${l.venc}T12:00:00Z`)
      .toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: 'UTC' })}</div>`;
    ultimoDia = l.venc;
    const entra = l.tipo === 'receita';
    return dia + _linhaResumo({
      nome: l.nome, detalhe: _esc(l.desc), valor: `${entra ? '+' : '-'} ${_fmtBRL(l.valor)}`,
      classeValor: entra ? 'fin-sit-pago' : '', tipo: l.tipo, ids: [l.id],
    });
  }).join('');

  el.innerHTML = `
    <div class="fin-kpis">
      <div class="fin-kpi">
        <div class="fin-kpi-titulo">Saldo em caixa hoje <button class="fin-link" data-fin="caixa">${_state.caixa ? 'Ajustar' : 'Definir'}</button></div>
        ${_htmlCaixa(receitas, despesas, mes, hoje)}
      </div>
      <div class="fin-kpi">
        <div class="fin-kpi-titulo">Recebido no mês</div>
        <div class="fin-kpi-valor">${_fmtBRL(recFeito)}</div>
        <div class="fin-barra"><i style="width:${pct(recFeito, recPrevisto)}%; background:#34D399;"></i></div>
        <div class="fin-kpi-detalhe">${pct(recFeito, recPrevisto)}% dos ${_fmtBRL(recPrevisto)} previstos</div>
      </div>
      <div class="fin-kpi">
        <div class="fin-kpi-titulo">Pago no mês</div>
        <div class="fin-kpi-valor">${_fmtBRL(desFeito)}</div>
        <div class="fin-barra"><i style="width:${pct(desFeito, desPrevisto)}%; background:#9CA3AF;"></i></div>
        <div class="fin-kpi-detalhe">${pct(desFeito, desPrevisto)}% dos ${_fmtBRL(desPrevisto)} previstos</div>
      </div>
      <div class="fin-kpi">
        <div class="fin-kpi-titulo">Clientes em atraso</div>
        <div class="fin-kpi-valor ${atrasadas.length ? 'fin-sit-atrasado' : ''}">${_fmtBRL(_somar(atrasadas))}</div>
        <div class="fin-kpi-detalhe">Inadimplência do mês: <strong>${inadimplencia}%</strong> do que já venceu${
          anteriores > 0 ? `<br>${_fmtBRL(anteriores)} de meses anteriores` : ''}${
          deChurn > 0 ? `<br>Fora isso, ${_fmtBRL(deChurn)} de inadimplentes de churn` : ''}</div>
      </div>
    </div>

    <div class="fin-resumos">
      <section class="fin-resumo">
        <div class="fin-resumo-cab"><h2>Quem está devendo</h2><span>${_plural(devedores.length, 'cliente', 'clientes')}</span></div>
        <div class="fin-resumo-lista">
          ${devedores.map(d => _linhaResumo({
            nome: d.nome,
            detalhe: `<span class="fin-sit-atrasado">${_plural(d.dias, 'dia', 'dias')} de atraso</span>${d.itens.length > 1 ? ` em ${d.itens.length} cobranças` : ''}`,
            valor: _fmtBRL(d.valor), tipo: 'receita', ids: d.itens.map(l => l.id),
          })).join('') || '<div class="fin-empty-state">Nenhum cliente em atraso.</div>'}
        </div>
      </section>
      <section class="fin-resumo">
        <div class="fin-resumo-cab"><h2>Próximos 7 dias</h2><span>Entra ${_fmtBRL(_somar(proximos.filter(l => l.tipo === 'receita')))}, sai ${_fmtBRL(_somar(proximos.filter(l => l.tipo === 'despesa')))}</span></div>
        <div class="fin-resumo-lista">
          ${linhasVencidas}${linhasProximos || (linhasVencidas ? '' : '<div class="fin-empty-state">Nada vence nos próximos 7 dias.</div>')}
        </div>
      </section>
    </div>

    ${_htmlDemonstrativo(receitas, despesas, hoje)}`;
}

const _ICONE_LIXEIRA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';

function _renderLista(tipo) {
  const painel = document.getElementById(`panel-${tipo}`);
  if (!painel) return;
  const aba = _state.abas[tipo];
  const info = _TIPOS[tipo];
  const itens = _itensDaAba(tipo);
  const visiveis = _itensVisiveis(tipo);
  const pendente = l => l.situacao === 'aberto' || l.situacao === 'atrasado';
  const selecionaveis = visiveis.filter(pendente);

  // Só fica selecionado o que está à vista
  const marcados = selecionaveis.filter(l => aba.sel.has(l.id));
  aba.sel = new Set(marcados.map(l => l.id));

  const filtros = { todos: 'Todos', atrasado: 'Atrasados', aberto: 'A vencer', pago: info.feitos };
  painel.querySelector('.fin-chips').innerHTML = Object.entries(filtros).map(([chave, rotulo]) => `
    <button class="fin-chip" data-fin="filtro" data-type="${tipo}" data-filtro="${chave}" aria-pressed="${aba.filtro === chave}">${rotulo} (${
      chave === 'todos' ? itens.length : itens.filter(l => l.situacao === chave).length})</button>`).join('');

  const lote = painel.querySelector('.fin-lote');
  lote.hidden = marcados.length === 0;
  lote.innerHTML = marcados.length === 0 ? '' : `
    <span>${_plural(marcados.length, 'selecionado', 'selecionados')}, ${_fmtBRL(_somar(marcados))}</span>
    <button class="btn btn-cyan fin-btn-baixa" data-fin="baixa" data-type="${tipo}" data-ids="${marcados.map(l => l.id).join(',')}">Dar baixa</button>
    <button class="fin-link" data-fin="limpar-selecao" data-type="${tipo}">Limpar seleção</button>`;

  const todos = painel.querySelector('[data-fin-todos]');
  todos.disabled = selecionaveis.length === 0;
  todos.checked = selecionaveis.length > 0 && marcados.length === selecionaveis.length;

  const tbody = painel.querySelector('tbody');
  if (_state.erroCarga || visiveis.length === 0) {
    const aviso = _state.erroCarga ? 'Não foi possível carregar os lançamentos. Atualize a página para tentar de novo.'
      : itens.length ? 'Nenhum lançamento com esse filtro.'
      : `Nenhum lançamento de ${info.nomePlural} em ${_state.selectedPeriod}.`;
    tbody.innerHTML = `<tr><td colspan="8" class="fin-empty-state">${aviso}</td></tr>`;
    return;
  }
  tbody.innerHTML = visiveis.map(l => {
    const classeTipo = l.recorrencia === 'Recorrente' ? 'fin-type-recorrente' : (l.recorrencia === 'Parcelado' ? 'fin-type-parcelado' : 'fin-type-pontual');
    return `
      <tr class="fin-row-clickable" data-id="${l.id}" data-type="${tipo}">
        <td class="fin-cel-check">${pendente(l) ? `<input type="checkbox" data-fin-sel="${l.id}" data-type="${tipo}" aria-label="Selecionar ${_esc(l.nome)}" ${aba.sel.has(l.id) ? 'checked' : ''} />` : ''}</td>
        <td><span class="fin-name-main">${_esc(l.nome)}</span></td>
        <td>${_esc(l.desc)}</td>
        <td><span class="fin-type-badge ${classeTipo}">${_esc(l.recorrencia)}</span></td>
        <td>${_formatISODate(l.venc)}</td>
        <td>${_textoSituacao(l)}</td>
        <td class="fin-value-cell fin-cel-valor">${_fmtBRL(l.valor)}</td>
        <td class="fin-cel-acoes">
          ${pendente(l) ? _botaoBaixa(tipo, [l.id]) : ''}
          ${l.situacao === 'pago' ? `<button class="fin-link" data-fin="desfazer" data-type="${tipo}" data-ids="${l.id}">Desfazer</button>` : ''}
          <button class="fin-btn-delete-row" data-fin="excluir" data-type="${tipo}" data-ids="${l.id}" title="Excluir" aria-label="Excluir ${_esc(l.nome)}">${_ICONE_LIXEIRA}</button>
        </td>
      </tr>`;
  }).join('');
}

function _renderInadimplentes() {
  const painel = document.getElementById('panel-inadimplentes');
  if (!painel) return;
  const hoje = _hojeIso();
  const itens = _lancamentos('receita').filter(_naAbaInadimplentes);
  const devendo = itens.filter(l => l.inadimplente);
  const clientes = new Set(devendo.map(l => l.grupo)).size;

  const aba = document.querySelector('.fin-aba[data-tab="inadimplentes"]');
  if (aba) aba.textContent = clientes ? `Inadimplentes (${clientes})` : 'Inadimplentes';

  const resumo = painel.querySelector('.fin-inad-resumo');
  resumo.innerHTML = devendo.length
    ? `<strong>${_plural(clientes, 'cliente', 'clientes')} em churn devendo ${_fmtBRL(_somar(devendo))}.</strong> Entram aqui quando vira o mês do churn sem baixa.`
    : 'Nenhum cliente em churn devendo. Quem vira churn tem até o fim do mês do churn para pagar; sem baixa, aparece aqui.';

  const tbody = painel.querySelector('tbody');
  if (_state.erroCarga || !itens.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="fin-empty-state">${_state.erroCarga
      ? 'Não foi possível carregar os lançamentos. Atualize a página para tentar de novo.'
      : 'Nada por aqui.'}</td></tr>`;
    return;
  }

  const grupos = new Map();
  itens.forEach(l => grupos.set(l.grupo, [...(grupos.get(l.grupo) || []), l]));
  tbody.innerHTML = [...grupos.values()]
    .map(g => g.sort((a, b) => a.venc.localeCompare(b.venc)))
    .sort((a, b) => _somar(b.filter(l => l.inadimplente)) - _somar(a.filter(l => l.inadimplente)))
    .map(g => {
      const deve = g.filter(l => l.inadimplente);
      const cab = `
        <tr class="fin-inad-cliente">
          <th colspan="5" scope="rowgroup">${_esc(g[0].nome)} <span>churn em ${_formatISODate(g[0].churn)}</span></th>
          <td class="fin-cel-valor ${deve.length ? 'fin-sit-atrasado' : ''}">${deve.length ? _fmtBRL(_somar(deve)) : ''}</td>
          <td class="fin-cel-acoes">${deve.length > 1 ? _botaoBaixa('receita', deve.map(l => l.id)).replace('Dar baixa', 'Baixa em tudo') : ''}</td>
        </tr>`;
      return cab + g.map(l => `
        <tr class="fin-row-clickable" data-id="${l.id}" data-type="receita">
          <td></td>
          <td>${_esc(l.desc)}</td>
          <td>${_formatISODate(l.venc)}</td>
          <td colspan="2">${l.inadimplente ? `<span class="fin-sit-atrasado">Atrasado há ${_plural(_diasEntre(l.venc, hoje), 'dia', 'dias')}</span>` : _textoSituacao(l)}</td>
          <td class="fin-value-cell fin-cel-valor">${_fmtBRL(l.valor)}</td>
          <td class="fin-cel-acoes">
            ${l.inadimplente ? _botaoBaixa('receita', [l.id]) : ''}
            <button class="fin-btn-delete-row" data-fin="excluir" data-type="receita" data-ids="${l.id}" title="Excluir" aria-label="Excluir ${_esc(l.desc)} de ${_esc(l.nome)}">${_ICONE_LIXEIRA}</button>
          </td>
        </tr>`).join('');
    }).join('');
}

function _renderAll() {
  _renderGeral();
  _renderLista('receita');
  _renderLista('despesa');
  _renderInadimplentes();
}

// ── Valores digitados em reais ──────────────────────────────────────
/** Entende 32.450 / 32.450,00 / 32450 / 32450,5 / 32450.50. Retorna NaN se não for um valor. */
function _lerValorBR(texto) {
  let s = String(texto ?? '').replace(/R\$|\s/g, '');
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(s)) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return Number(s);
}

function _valorParaCampo(valor) {
  if (valor === null || valor === undefined || valor === '') return '';
  return Number(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Mostra embaixo do campo como o valor digitado será gravado */
function _ligarCampoValor(input) {
  if (!input) return;
  const aviso = document.createElement('span');
  aviso.className = 'fin-valor-lido';
  aviso.setAttribute('aria-live', 'polite');
  input.after(aviso);
  const atualizar = () => {
    const v = _lerValorBR(input.value);
    aviso.textContent = input.value.trim() === '' ? '' : (isNaN(v) ? 'Valor inválido' : `Será gravado como ${_fmtBRL(v)}`);
    aviso.classList.toggle('invalido', isNaN(v));
  };
  input.addEventListener('input', atualizar);
  atualizar();
}

// ── Janelas de baixa e de saldo inicial ─────────────────────────────
/**
 * Janela com os campos informados. aoEnviar(overlay) devolve uma mensagem de erro,
 * ou nada quando deu certo (a janela fecha).
 */
function _montarJanela({ titulo, texto, campos, botao, aoEnviar }) {
  document.getElementById('fin-janela')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'fin-dz-overlay';
  overlay.id = 'fin-janela';
  overlay.innerHTML = `
    <form class="fin-dz-card" role="dialog" aria-modal="true" aria-labelledby="fin-janela-titulo" novalidate>
      <div class="fin-modal-header"><h3 class="fin-modal-title" id="fin-janela-titulo">${_esc(titulo)}</h3></div>
      <p class="fin-dz-text">${_esc(texto)}</p>
      ${campos}
      <p class="fin-janela-erro" role="alert" hidden></p>
      <div class="fin-dz-actions">
        <button class="btn btn-ghost" type="button" data-cancelar>Cancelar</button>
        <button class="btn btn-cyan" type="submit">${_esc(botao)}</button>
      </div>
    </form>`;
  document.body.appendChild(overlay);

  const erro = overlay.querySelector('.fin-janela-erro');
  const enviar = overlay.querySelector('[type=submit]');
  const fechar = () => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') fechar(); };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-cancelar]')) fechar();
  });
  overlay.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    enviar.disabled = true;
    const falha = await aoEnviar(overlay);
    if (!falha) return fechar();
    erro.textContent = falha;
    erro.hidden = false;
    enviar.disabled = false;
  });
  return overlay;
}

/**
 * Janela com data e, se "valor" for informado, um campo de valor. aoConfirmar recebe
 * { valor, data } e devolve uma mensagem de erro, ou nada quando deu certo (a janela fecha).
 */
function _abrirJanela({ titulo, texto, valor, rotuloValor, data, rotuloData, dataMax, botao, aoConfirmar }) {
  const temValor = valor !== undefined;
  const overlay = _montarJanela({
    titulo, texto, botao,
    campos: `
      ${temValor ? `<div class="fin-form-group">
        <label class="fin-form-label" for="fin-janela-valor">${rotuloValor}</label>
        <input class="fin-form-input" id="fin-janela-valor" inputmode="decimal" autocomplete="off" value="${_valorParaCampo(valor)}" />
      </div>` : ''}
      <div class="fin-form-group">
        <label class="fin-form-label" for="fin-janela-data">${rotuloData}</label>
        <input class="fin-form-input" id="fin-janela-data" type="date" value="${data}" ${dataMax ? `max="${dataMax}"` : ''} />
      </div>`,
    aoEnviar: () => {
      const v = temValor ? _lerValorBR(campoValor.value) : undefined;
      if (temValor && isNaN(v)) return 'Digite um valor, por exemplo 1.500,00.';
      if (!campoData.value) return 'Escolha uma data.';
      if (dataMax && campoData.value > dataMax) return 'A data não pode ser depois de hoje.';
      return aoConfirmar({ valor: v, data: campoData.value });
    },
  });
  const campoValor = overlay.querySelector('#fin-janela-valor');
  const campoData = overlay.querySelector('#fin-janela-data');
  _ligarCampoValor(campoValor);
  (campoValor || campoData).focus();
  campoValor?.select();
}

/** Correção manual de um mês do demonstrativo; campo vazio volta ao cálculo automático */
function _abrirAjusteMes(mes) {
  const d = _dadosDemonstrativo(_lancamentos('receita'), _lancamentos('despesa'), _hojeIso(), _state.demonstrativo)
    .find(x => x.mes === mes);
  if (!d) return;
  const inadAuto = d.auto.vencido > 0 ? `${(d.auto.atrasado / d.auto.vencido * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : 'sem dados';
  const campo = (chave, rotulo, automatico) => `
    <div class="fin-form-group">
      <label class="fin-form-label" for="fin-ajuste-${chave}">${rotulo}</label>
      <input class="fin-form-input" id="fin-ajuste-${chave}" inputmode="decimal" autocomplete="off"
        placeholder="Automático: ${automatico}" value="${_valorParaCampo(d.ajuste[chave])}" />
    </div>`;

  const overlay = _montarJanela({
    titulo: `Corrigir ${_nomeMes(mes)}`,
    texto: 'O valor digitado fica fixo, no Previsto e no Realizado, e para de acompanhar os lançamentos. Deixe o campo vazio para usar o automático.',
    campos: campo('entradas', 'Entradas', _fmtBRL(d.auto.entradas))
      + campo('saidas', 'Saídas', _fmtBRL(d.auto.saidas))
      + campo('inadimplencia', 'Inadimplência (%)', inadAuto),
    botao: 'Salvar',
    aoEnviar: async (janela) => {
      const ler = (chave) => {
        const texto = janela.querySelector(`#fin-ajuste-${chave}`).value.replace('%', '').trim();
        return texto === '' ? null : _lerValorBR(texto);
      };
      const ajuste = { entradas: ler('entradas'), saidas: ler('saidas'), inadimplencia: ler('inadimplencia') };
      const invalido = v => v !== null && !(v >= 0);
      if (invalido(ajuste.entradas) || invalido(ajuste.saidas)) return 'Digite valores válidos, por exemplo 1.500,00.';
      if (invalido(ajuste.inadimplencia) || ajuste.inadimplencia > 100) return 'A inadimplência vai de 0 a 100%.';
      const { data, error } = await FinanceiroDemonstrativoAjustes.set(mes, ajuste);
      if (error) {
        console.error('[Financeiro] Erro ao salvar ajuste do demonstrativo:', error);
        return 'Não foi possível salvar a correção. Tente de novo.';
      }
      _state.ajustes = [..._state.ajustes.filter(a => a.mes !== mes), data];
      _renderGeral();
      _showToast('Demonstrativo atualizado');
    },
  });
  _ligarCampoValor(overlay.querySelector('#fin-ajuste-entradas'));
  _ligarCampoValor(overlay.querySelector('#fin-ajuste-saidas'));
  overlay.querySelector('#fin-ajuste-entradas').focus();
}

/** Atualiza os lançamentos já carregados, sem buscar tudo de novo no banco */
function _aplicarLocal(tipo, ids, payload) {
  const { lista, campos } = _TIPOS[tipo];
  lista().forEach(o => { if (ids.includes(Number(o[campos.id]))) Object.assign(o, payload); });
  _renderAll();
}

function _abrirBaixa(tipo, ids) {
  const info = _TIPOS[tipo];
  const itens = _lancamentos(tipo).filter(l => ids.includes(l.id));
  if (!itens.length) return;
  const um = itens.length === 1;
  const hoje = _hojeIso();

  _abrirJanela({
    titulo: um ? `Dar baixa: ${itens[0].nome}` : `Dar baixa em ${itens.length} lançamentos`,
    texto: um
      ? `${itens[0].desc}, vencimento em ${_formatISODate(itens[0].venc)}. Se mudar o valor, o lançamento passa a ter o valor novo.`
      : `Total de ${_fmtBRL(_somar(itens))}. Todos ficam com a mesma data.`,
    valor: um ? itens[0].valor : undefined, rotuloValor: info.valorFeito,
    data: hoje, dataMax: hoje, rotuloData: info.dataFeito, botao: 'Dar baixa',
    aoConfirmar: async ({ valor, data }) => {
      if (um && valor < 0) return 'O valor não pode ser negativo.';
      const payload = { [info.campos.status]: 'Pago', [info.campos.baixa]: `${data}T12:00:00.000Z` };
      if (um) payload[info.campos.valor] = valor;
      const idsBaixa = itens.map(l => l.id);
      const { error } = await info.api.updateMany(idsBaixa, payload);
      if (error) {
        console.error('[Financeiro] Erro ao dar baixa:', error);
        return 'Não foi possível gravar a baixa. Tente de novo.';
      }
      _aplicarLocal(tipo, idsBaixa, payload);
      _showToast(um ? `Baixa registrada: ${_esc(itens[0].nome)}` : `Baixa registrada em ${itens.length} lançamentos`);
    },
  });
}

async function _desfazerBaixa(tipo, ids) {
  const { api, campos } = _TIPOS[tipo];
  const payload = { [campos.status]: 'Pendente', [campos.baixa]: null };
  const { error } = await api.updateMany(ids, payload);
  if (error) {
    console.error('[Financeiro] Erro ao desfazer baixa:', error);
    _showToast('Não foi possível desfazer a baixa.');
    return;
  }
  _aplicarLocal(tipo, ids, payload);
  _showToast('Baixa desfeita');
}

function _abrirSaldoInicial() {
  _abrirJanela({
    titulo: 'Saldo inicial do caixa',
    texto: 'Informe quanto havia na conta no começo do dia escolhido. Caixa e atrasos passam a contar a partir dessa data, e o que venceu antes fica de fora.',
    valor: _state.caixa?.saldo_inicial ?? '', rotuloValor: 'Saldo na conta',
    data: _state.caixa?.data_inicio ?? `${_hojeIso().slice(0, 7)}-01`, rotuloData: 'Contar a partir de', botao: 'Salvar',
    aoConfirmar: async ({ valor, data }) => {
      const { data: salvo, error } = await FinanceiroCaixaInicial.set(data, valor);
      if (error) {
        console.error('[Financeiro] Erro ao salvar saldo inicial:', error);
        return 'Não foi possível salvar o saldo inicial. Tente de novo.';
      }
      _state.caixa = salvo;
      _renderAll();
      _showToast('Saldo inicial salvo');
    },
  });
}

async function _excluirLancamento(tipo, id, btn) {
  btn.disabled = true;
  let resultado;
  if (tipo === 'receita') {
    const receita = _state.receitas.find(r => Number(r.receita_id) === id);
    resultado = receita ? await _fluxoExcluirReceita(receita) : await FinanceiroReceitas.delete(id);
  } else {
    resultado = confirm('Deseja realmente excluir esta despesa?') ? await FinanceiroDespesas.delete(id) : { cancelado: true };
  }
  if (resultado.cancelado) { btn.disabled = false; return; }
  if (resultado.error) {
    console.error(resultado.error);
    _showToast(`Erro ao excluir ${tipo}.`);
    btn.disabled = false;
    return;
  }
  _showToast(tipo === 'receita' ? 'Receita excluída!' : 'Despesa excluída!');
  _loadData();
}

/** Eventos da área de conteúdo num só lugar, porque as listas são redesenhadas a cada mudança */
function _ligarConteudo(area) {
  area.addEventListener('click', (e) => {
    const alvo = e.target.closest('[data-fin]');
    if (alvo) {
      const { fin, type } = alvo.dataset;
      const ids = (alvo.dataset.ids || '').split(',').filter(Boolean).map(Number);
      if (fin === 'caixa') _abrirSaldoInicial();
      if (fin === 'baixa') _abrirBaixa(type, ids);
      if (fin === 'desfazer') _desfazerBaixa(type, ids);
      if (fin === 'excluir') _excluirLancamento(type, ids[0], alvo);
      if (fin === 'ajustar-mes') _abrirAjusteMes(alvo.dataset.mes);
      if (fin === 'demonstrativo') { _state.demonstrativo = alvo.dataset.visao; _renderGeral(); }
      if (fin === 'filtro') { _state.abas[type].filtro = alvo.dataset.filtro; _renderLista(type); }
      if (fin === 'limpar-selecao') { _state.abas[type].sel.clear(); _renderLista(type); }
      return;
    }
    // Clique na linha abre a edição
    const linha = e.target.closest('.fin-row-clickable');
    if (!linha || e.target.closest('.fin-cel-check')) return;
    const id = Number(linha.dataset.id);
    if (linha.dataset.type === 'receita') {
      const r = _state.receitas.find(x => Number(x.receita_id) === id);
      if (r) _abrirModalEdicaoReceita(r);
    } else {
      const d = _state.despesas.find(x => Number(x.despesa_id) === id);
      if (d) _abrirModalEdicaoDespesa(d);
    }
  });

  area.addEventListener('change', (e) => {
    const { finSel, finTodos, type } = e.target.dataset;
    if (finSel !== undefined) {
      const { sel } = _state.abas[type];
      if (e.target.checked) sel.add(Number(finSel)); else sel.delete(Number(finSel));
      _renderLista(type);
    } else if (finTodos !== undefined) {
      _state.abas[type].sel = new Set(e.target.checked ? _itensVisiveis(type).map(l => l.id) : []);
      _renderLista(type);
    }
  });

  area.addEventListener('input', (e) => {
    if (!e.target.matches('.fin-busca')) return;
    const { type } = e.target.dataset;
    _state.abas[type].busca = e.target.value;
    _renderLista(type);
  });
}

function _painelLista(tipo, colNome, colDesc, placeholder) {
  return `
    <div class="fin-tab-panel" id="panel-${tipo}" role="tabpanel">
      <div class="fin-filtros">
        <input class="fin-form-input fin-busca" type="search" placeholder="${placeholder}" aria-label="${placeholder}" data-type="${tipo}" />
        <div class="fin-chips"></div>
      </div>
      <div class="fin-lote" hidden></div>
      <div class="fin-table-wrapper">
        <table class="fin-table">
          <thead><tr>
            <th class="fin-cel-check"><input type="checkbox" data-fin-todos data-type="${tipo}" aria-label="Selecionar todos da lista" disabled /></th>
            <th>${colNome}</th><th>${colDesc}</th><th>Tipo</th><th>Vencimento</th><th>Situação</th><th class="fin-cel-valor">Valor</th><th></th>
          </tr></thead>
          <tbody><tr><td colspan="8" class="fin-empty-state"><span class="smc-loading">Carregando...</span></td></tr></tbody>
        </table>
      </div>
    </div>`;
}

// Componente Exportado
export default {
  render() {
    if (!UserStore.isAdmin()) {
      return `
        <div class="page-outlet" style="display: flex; align-items: center; justify-content: center; height: 70vh; text-align: center;">
          <div style="max-width: 420px; background: #0D0D0D; border: 1px solid rgba(239, 68, 68, 0.2); padding: 40px; border-radius: 20px;">
            <div style="width: 64px; height: 64px; background: rgba(239, 68, 68, 0.1); color: #EF4444; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px;">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 32px; height: 32px;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </div>
            <h2 style="color: #FFF; font-size: 20px; font-weight: 700; margin-bottom: 10px;">Acesso Restrito</h2>
            <p style="color: var(--text-secondary); font-size: 13px; line-height: 1.6; margin-bottom: 24px;">
              Esta área é de acesso exclusivo para administradores do sistema. Se você acredita que isso é um erro, contate o suporte.
            </p>
            <a href="#inicio" class="btn btn-cyan" style="display: inline-flex; padding: 10px 24px; text-decoration: none; border-radius: 8px;">Voltar para o Início</a>
          </div>
        </div>
      `;
    }

    const periods = _generatePeriods();
    const activePeriod = _state.selectedPeriod;

    const periodsHTML = periods.map(p => `
      <button class="fin-dropdown-item ${p === activePeriod ? 'active' : ''}" data-period="${p}">${p}</button>
    `).join('');

    return `
      <!-- Cabeçalho (Header) -->
      <div class="page-header">
        <div class="page-title-block">
          <h1>Gestão Financeira</h1>
          <p>${today()}</p>
        </div>
        <div class="header-actions">
          <!-- Filtro de período -->
          <div class="fin-filter-container">
            <button class="fin-select-btn" id="fin-period-trigger">
              <span>${activePeriod}</span>
              <svg viewBox="0 0 24 24" stroke="currentColor"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <div class="fin-dropdown-menu" id="fin-period-dropdown">
              ${periodsHTML}
            </div>
          </div>
          <!-- Botão Sincronizar Mensalidades -->
          <button class="btn btn-ghost" id="btn-sincronizar-mensalidades" title="Sincroniza automaticamente as mensalidades dos clientes ativos para este mês" style="gap: 8px;">
            <svg viewBox="0 0 24 24" style="width:14px;height:14px;"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
            Sincronizar Mensalidades
          </button>
          <!-- Botão Primário Ciano -->
          <button class="btn btn-cyan" id="btn-nova-movimentacao">
            <svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            Nova Movimentação
          </button>
        </div>
      </div>

      <!-- Abas -->
      <div class="fin-abas" role="tablist">
        <button class="fin-aba active" role="tab" aria-selected="true" data-tab="geral">Visão geral</button>
        <button class="fin-aba" role="tab" aria-selected="false" data-tab="receita">Receber</button>
        <button class="fin-aba" role="tab" aria-selected="false" data-tab="despesa">Pagar</button>
        <button class="fin-aba" role="tab" aria-selected="false" data-tab="inadimplentes">Inadimplentes</button>
      </div>

      <div id="fin-conteudo">
        <div class="fin-tab-panel active" id="panel-geral" role="tabpanel">
          <div class="fin-empty-state"><span class="smc-loading">Carregando...</span></div>
        </div>
        ${_painelLista('receita', 'Cliente', 'Descrição', 'Buscar cliente')}
        ${_painelLista('despesa', 'Despesa', 'Categoria', 'Buscar despesa')}
        <div class="fin-tab-panel" id="panel-inadimplentes" role="tabpanel">
          <p class="fin-inad-resumo"></p>
          <div class="fin-table-wrapper">
            <table class="fin-table">
              <thead><tr><th>Cliente</th><th>Descrição</th><th>Vencimento</th><th colspan="2">Situação</th><th class="fin-cel-valor">Valor</th><th></th></tr></thead>
              <tbody><tr><td colspan="7" class="fin-empty-state"><span class="smc-loading">Carregando...</span></td></tr></tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  },

  onMount() {
    if (!UserStore.isAdmin()) return;
    staggerAnimation(document.querySelector('.page-outlet'));

    _state.abas = _abasLimpas();
    _ligarConteudo(document.getElementById('fin-conteudo'));

    // Carrega dados assincronamente da base
    _loadData();

    // Dropdown de Período
    const periodTrigger = document.getElementById('fin-period-trigger');
    const periodDropdown = document.getElementById('fin-period-dropdown');

    if (periodTrigger && periodDropdown) {
      periodTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        periodTrigger.classList.toggle('active');
        periodDropdown.classList.toggle('show');
      });

      // Fechar ao clicar fora
      document.addEventListener('click', () => {
        periodTrigger.classList.remove('active');
        periodDropdown.classList.remove('show');
      });

      // Escolher período
      periodDropdown.querySelectorAll('.fin-dropdown-item').forEach(item => {
        item.addEventListener('click', async (e) => {
          e.stopPropagation();
          const selected = item.dataset.period;
          _state.selectedPeriod = selected;
          periodTrigger.querySelector('span').textContent = selected;

          periodDropdown.querySelectorAll('.fin-dropdown-item').forEach(btn => btn.classList.remove('active'));
          item.classList.add('active');

          periodTrigger.classList.remove('active');
          periodDropdown.classList.remove('show');

          _showToast(`Filtro aplicado: ${selected}`);
          // Sincroniza faturas automaticamente ao navegar para o período
          await _sincronizarMensalidadesPeriodo(selected, true);
          _renderAll();
        });
      });
    }

    // Alternância de Abas (Tabs)
    document.querySelectorAll('.fin-aba').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.fin-aba').forEach(b => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', String(b === btn));
        });
        document.querySelectorAll('#fin-conteudo > .fin-tab-panel').forEach(p => {
          p.classList.toggle('active', p.id === `panel-${btn.dataset.tab}`);
        });
      });
    });

    // Botão Sincronizar Mensalidades
    const btnSinc = document.getElementById('btn-sincronizar-mensalidades');
    if (btnSinc) {
      btnSinc.addEventListener('click', async () => {
        btnSinc.classList.add('smc-loading');
        btnSinc.disabled = true;
        await _sincronizarMensalidadesPeriodo(_state.selectedPeriod, false, true);
        btnSinc.classList.remove('smc-loading');
        btnSinc.disabled = false;
        _renderAll();
      });
    }

    // Botão "+ Nova Movimentação"
    const btnNova = document.getElementById('btn-nova-movimentacao');
    if (btnNova) {
      btnNova.addEventListener('click', _abrirModalNovaMovimentacao);
    }
  },

  onDestroy() {
    const modal = document.getElementById('fin-modal-overlay');
    if (modal) modal.remove();
    document.getElementById('fin-janela')?.remove();
  }
};
