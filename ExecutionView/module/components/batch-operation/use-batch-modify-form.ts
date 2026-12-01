import { useState } from 'react';

/** Batch Modify 的增量表单状态；空字符串表示该字段不改。 */
export function useBatchModifyForm(open: boolean) {
  const [newQty, setNewQty] = useState('');
  const [newOrderType, setNewOrderType] = useState('');
  const [newLimitPrice, setNewLimitPrice] = useState('');
  const [newStopPrice, setNewStopPrice] = useState('');
  const [newTif, setNewTif] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [notesDirty, setNotesDirty] = useState(false);

  // 对话框打开时重置表单（渲染期间调整 state，避免 effect 内同步 setState）
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setNewQty('');
      setNewOrderType('');
      setNewLimitPrice('');
      setNewStopPrice('');
      setNewTif('');
      setNewNotes('');
      setNotesDirty(false);
    }
  }

  return {
    newQty,
    setNewQty,
    newOrderType,
    setNewOrderType,
    newLimitPrice,
    setNewLimitPrice,
    newStopPrice,
    setNewStopPrice,
    newTif,
    setNewTif,
    newNotes,
    setNewNotes,
    notesDirty,
    setNotesDirty,
  };
}
