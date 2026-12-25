import { Module } from '@nestjs/common';
import { BreadthController } from './breadth.controller.ts';
import { BreadthRepository } from './breadth.repository.ts';
import { BreadthService } from './breadth.service.ts';

export class BreadthModule {}
Module({ controllers: [BreadthController], providers: [BreadthRepository, BreadthService] })(BreadthModule);
